"""Publish only the four reviewed Android/telephone overview pages, with a private backup."""
import argparse
import asyncio
import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

PREFIX = "guides/integrations/telephony/"
ALLOWED = {(PREFIX + name, lang) for name in ("overview", "android-mobile") for lang in ("en", "tr")}


def validate(pages):
    if len(pages) != 4 or {(p["path"], p["lang"]) for p in pages} != ALLOWED:
        raise ValueError("Expected only English/Turkish Android and telephone overview pages")
    for page in pages:
        if not all(page.get(k) for k in ("title", "excerpt", "content")):
            raise ValueError("Incomplete page: " + page["path"])


def build(docs_dir):
    from import_mdx_to_mongo import parse_frontmatter, convert_mdx_to_html
    from sync_telephony_docs import normalize
    local = Path(__file__).resolve().parents[2] / "content/guides/integrations/telephony/tr"
    pages = []
    for lang in ("en", "tr"):
        for name in ("overview", "android-mobile"):
            path = PREFIX + name
            source = docs_dir / (path + ".mdx") if lang == "en" else local / (name + ".mdx")
            meta, body = parse_frontmatter(source.read_text(encoding="utf-8"))
            pages.append(dict(path=path, lang=lang, title=meta["title"], excerpt=meta["description"],
                              content=normalize(convert_mdx_to_html(body))))
    validate(pages)
    return pages


async def publish(pages, backup=None):
    from motor.motor_asyncio import AsyncIOMotorClient
    validate(pages)
    client = AsyncIOMotorClient(os.environ["MONGO_URL"])
    try:
        db = client[os.environ.get("DB_NAME", "verasist_docs")]
        updates, inserts = [], []
        now = datetime.now(timezone.utc).isoformat()
        for page in pages:
            matches = await db.documents.find({"path": page["path"], "lang": page["lang"]}, {"_id": 0}).to_list(None)
            if len(matches) > 1 or (page["path"].endswith("/overview") and len(matches) != 1):
                raise ValueError("Missing/duplicate existing page: " + str((page["path"], page["lang"])))
            fields = {k: page[k] for k in ("title", "excerpt", "content")}
            if matches:
                old = matches[0]
                if any(old.get(k) != v for k, v in fields.items()):
                    updates.append((old, {**fields, "updated_at": now}))
            else:
                reference = await db.documents.find_one({"path": PREFIX + "inbound", "lang": page["lang"]})
                if not reference:
                    raise ValueError("Missing telephone navigation parent")
                inserts.append({**page, "id": str(uuid.uuid4()), "slug": page["path"].replace("/", "-"),
                                "section_id": reference["section_id"], "parent_id": reference.get("parent_id"),
                                "order": 12, "published": True, "created_at": now, "updated_at": now})
        print(json.dumps({"updates": len(updates), "inserts": len(inserts)}, ensure_ascii=False))
        if backup is None:
            return
        with Path(backup).open("x", encoding="utf-8") as stream:
            json.dump({"documents": [old for old, _ in updates], "inserted_documents": inserts}, stream,
                      ensure_ascii=False, indent=2, default=str)
        for old, fields in updates:
            query = {"id": old["id"], "content": old.get("content", "")}
            if "updated_at" in old:
                query["updated_at"] = old["updated_at"]
            result = await db.documents.update_one(query, {"$set": fields})
            if result.matched_count != 1:
                raise RuntimeError("Concurrent CMS edit: " + old["id"])
        for document in inserts:
            if await db.documents.find_one({"path": document["path"], "lang": document["lang"]}):
                raise RuntimeError("Concurrent CMS insert")
            await db.documents.insert_one(document)
        for page in pages:
            actual = await db.documents.find_one({"path": page["path"], "lang": page["lang"]})
            assert all(actual[k] == page[k] for k in ("title", "excerpt", "content"))
        print("Applied and verified four scoped pages; existing IDs retained.")
    finally:
        client.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--docs-dir", type=Path)
    parser.add_argument("--input", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--backup", type=Path)
    args = parser.parse_args()
    if args.apply and not args.backup:
        parser.error("--apply requires a new private --backup path")
    if not args.input and not args.docs_dir:
        parser.error("provide --input or --docs-dir")
    pages = json.loads(args.input.read_text(encoding="utf-8")) if args.input else build(args.docs_dir)
    validate(pages)
    if args.output:
        args.output.write_text(json.dumps(pages, ensure_ascii=False, indent=2), encoding="utf-8")
    if args.input or args.apply:
        asyncio.run(publish(pages, args.backup if args.apply else None))
