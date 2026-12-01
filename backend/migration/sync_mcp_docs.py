"""Publish only reviewed English/Turkish MCP pages, preserving IDs and navigation.

Build: --docs-dir /path/to/docs --output /tmp/mcp-pages.json
Preview: --input /tmp/mcp-pages.json
Publish: --input /tmp/mcp-pages.json --apply --backup NEW_FILE
"""
import argparse
import asyncio
import json
import os
from pathlib import Path

PATH = 'guides/integrations/mcp'


def validate(pages):
    if len(pages) != 2 or {(p['path'], p['lang']) for p in pages} != {(PATH, 'en'), (PATH, 'tr')}:
        raise ValueError('Expected only English/Turkish MCP pages')
    for page in pages:
        if not all(page.get(k) for k in ('title', 'excerpt', 'content')):
            raise ValueError('Missing MCP page content or metadata')


def build(docs_dir):
    from import_mdx_to_mongo import parse_frontmatter, convert_mdx_to_html
    base = Path(__file__).resolve().parents[2] / 'content'
    pages = []
    for lang in ('en', 'tr'):
        source = docs_dir / (PATH + '.mdx') if lang == 'en' else base / 'guides/integrations/tr/mcp.mdx'
        meta, body = parse_frontmatter(source.read_text())
        pages.append(dict(path=PATH, lang=lang, title=meta['title'], excerpt=meta['description'],
                          content=convert_mdx_to_html(body) if lang == 'en' else body.strip()))
    validate(pages)
    return pages


async def publish(pages, backup=None):
    from motor.motor_asyncio import AsyncIOMotorClient
    validate(pages)
    client = AsyncIOMotorClient(os.environ['MONGO_URL'])
    try:
        db = client[os.environ.get('DB_NAME', 'verasist_docs')]
        existing = await db.documents.find({'path': PATH, 'lang': {'$in': ['en', 'tr']}}, {'_id': 0}).to_list(None)
        if len(existing) != 2 or {d['lang'] for d in existing} != {'en', 'tr'}:
            raise ValueError('Expected exactly two existing MCP pages')
        print(json.dumps({'pages': [{'path': PATH, 'lang': p['lang']} for p in pages], 'apply': backup is not None}))
        if backup is None:
            return
        with Path(backup).open('x') as output:
            json.dump({'documents': existing}, output, ensure_ascii=False, indent=2, default=str)
        for page in pages:
            old = next(d for d in existing if d['lang'] == page['lang'])
            fields = {k: page[k] for k in ('title', 'excerpt', 'content')}
            result = await db.documents.update_one({'id': old['id'], 'content': old['content']}, {'$set': fields})
            if result.matched_count != 1:
                raise RuntimeError('Concurrent CMS edit; stopped: ' + old['id'])
            saved = await db.documents.find_one({'id': old['id']}, {'_id': 0})
            assert saved == {**old, **fields}, 'Unexpected page or navigation change'
        print('Published and verified only English/Turkish MCP pages; IDs and navigation preserved.')
    finally:
        client.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--docs-dir', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--input', type=Path)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--backup', type=Path)
    args = parser.parse_args()
    if args.output and args.docs_dir:
        args.output.write_text(json.dumps(build(args.docs_dir), ensure_ascii=False, indent=2) + '\n')
    elif args.input:
        if args.apply and not args.backup:
            parser.error('--apply requires --backup NEW_FILE')
        asyncio.run(publish(json.loads(args.input.read_text()), args.backup if args.apply else None))
    else:
        parser.error('Use --docs-dir with --output, or --input')
