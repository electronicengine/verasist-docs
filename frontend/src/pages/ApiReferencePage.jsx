import { useEffect, useMemo, useState, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import axios from "axios";
import { Copy, Check, ChevronRight } from "lucide-react";
import { useLanguage } from "@/contexts/LanguageContext";
import { t } from "@/lib/translations";
import { findGroup, findEntry } from "@/lib/apiReferenceGroups";
import {
  fetchOpenApiSpec,
  getOperation,
  buildExampleFromSchema,
  DEFAULT_API_BASE_URL,
} from "@/lib/apiReferenceSpec";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import ApiSchemaFields, { FieldLabel, SchemaField } from "@/components/ApiSchemaFields";
import { Textarea } from "@/components/ui/textarea";

const API_KEY_STORAGE = "verasist_api_key";
const BASE_URL_STORAGE = "verasist_api_base_url";

const METHOD_COLORS = {
  GET: "bg-blue-500/10 text-blue-600 border-blue-500/30",
  POST: "bg-green-500/10 text-green-600 border-green-500/30",
  PUT: "bg-amber-500/10 text-amber-600 border-amber-500/30",
  PATCH: "bg-amber-500/10 text-amber-600 border-amber-500/30",
  DELETE: "bg-red-500/10 text-red-600 border-red-500/30",
};

function buildCurl({ method, url, headers, body }) {
  const parts = [`curl -X ${method} "${url}"`];
  for (const [key, value] of Object.entries(headers)) {
    if (!value) continue;
    parts.push(`  -H "${key}: ${value}"`);
  }
  if (body) parts.push(`  -d '${body}'`);
  return parts.join(" \\\n");
}

export default function ApiReferencePage() {
  const { groupSlug, "*": splat } = useParams();
  const { lang } = useLanguage();

  const group = findGroup(groupSlug);
  const entry = useMemo(() => findEntry(groupSlug, splat), [groupSlug, splat]);

  const requestForm = useRef(null);
  const [spec, setSpec] = useState(null);
  const [specError, setSpecError] = useState(null);
  const [baseUrl, setBaseUrl] = useState(
    () => localStorage.getItem(BASE_URL_STORAGE) || DEFAULT_API_BASE_URL,
  );
  const [apiKey, setApiKey] = useState(() => localStorage.getItem(API_KEY_STORAGE) || "");
  const [pathValues, setPathValues] = useState({});
  const [queryValues, setQueryValues] = useState({});
  const [bodyText, setBodyText] = useState("");
  const [sending, setSending] = useState(false);
  const [response, setResponse] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    localStorage.setItem(BASE_URL_STORAGE, baseUrl);
  }, [baseUrl]);
  useEffect(() => {
    localStorage.setItem(API_KEY_STORAGE, apiKey);
  }, [apiKey]);

  useEffect(() => {
    setSpec(null);
    setSpecError(null);
    let active = true;
    fetchOpenApiSpec(baseUrl)
      .then((value) => { if (active) setSpec(value); })
      .catch((err) => { if (active) setSpecError(err.message || String(err)); });
    return () => { active = false; };
  }, [baseUrl]);

  const operation = useMemo(() => {
    if (!spec || !entry) return null;
    // OpenAPI paths are recorded with the /api/v1 prefix; our config stores the bare path.
    return getOperation(spec, entry.method, `/api/v1${entry.path}`);
  }, [spec, entry]);

  const parameters = operation?.parameters || [];
  // Derive path params directly from the path template (not just from the spec):
  // this guarantees an input renders for every {placeholder}, even if the live
  // spec lookup fails or omits parameter metadata for some reason.
  const pathParamNames = useMemo(() => {
    const names = [];
    const re = /\{(\w+)\}/g;
    let m;
    while ((m = re.exec(entry?.path || ""))) names.push(m[1]);
    return names;
  }, [entry]);
  const pathParams = pathParamNames.map(
    (name) => parameters.find((p) => p.in === "path" && p.name === name) || { name, required: true, in: "path" },
  );
  const queryParams = parameters.filter((p) => p.in === "query");

  const requestBodySchema = operation?.requestBody?.content?.["application/json"]?.schema;

  const exampleBody = useMemo(() => {
    if (!spec || !requestBodySchema) return null;
    const example = { ...buildExampleFromSchema(spec, requestBodySchema), ...(entry?.requestExamples?.[0]?.body || {}) };
    if (example.run_type === "text") example.request_id = crypto.randomUUID();
    return example;
  }, [spec, requestBodySchema, entry]);

  // Reset form state whenever the resolved operation changes.
  useEffect(() => {
    setPathValues({});
    setQueryValues({});
    setResponse(null);
    setBodyText(exampleBody !== null ? JSON.stringify(exampleBody, null, 2) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry?.method, entry?.path, exampleBody]);

  if (!group || !entry) {
    return (
      <div className="py-16 text-muted-foreground" data-testid="apiref-not-found">
        Uç nokta bulunamadı.
      </div>
    );
  }

  const groupTitle = lang === "tr" ? group.title_tr : group.title_en;
  const entryTitle = lang === "tr" ? entry.title_tr : entry.title_en;
  const entryDescription = lang === "tr" ? entry.description_tr : entry.description_en;

  const resolvedPath = entry.path.replace(/\{(\w+)\}/g, (_, name) =>
    pathValues[name] !== undefined && pathValues[name] !== "" ? encodeURIComponent(pathValues[name]) : `{${name}}`,
  );
  const queryString = Object.entries(queryValues)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(typeof v === "object" ? JSON.stringify(v) : v)}`)
    .join("&");
  const fullUrl = `${baseUrl.replace(/\/+$/, "")}/api/v1${resolvedPath}${queryString ? `?${queryString}` : ""}`;

  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-API-Key": entry.tokenAuth ? undefined : apiKey || undefined,
  };

  const hasBody = !!requestBodySchema;

  const curlSnippet = buildCurl({
    method: entry.method,
    url: fullUrl,
    headers,
    body: hasBody && bodyText ? bodyText : null,
  });

  const handleCopyCurl = () => {
    navigator.clipboard?.writeText(curlSnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleSend = async () => {
    if (operation?.["x-requires-api-update"]) return;
    if (!requestForm.current?.reportValidity()) return;
    setSending(true);
    setResponse(null);
    let parsedBody;
    if (hasBody && bodyText.trim()) {
      try {
        parsedBody = JSON.parse(bodyText);
      } catch {
        setResponse({ error: t("apiRef.invalidJson", lang) });
        setSending(false);
        return;
      }
    }
    const startedAt = performance.now();
    try {
      const res = await axios.request({
        method: entry.method,
        url: fullUrl,
        headers,
        data: parsedBody,
        validateStatus: () => true,
      });
      setResponse({
        status: res.status,
        timeMs: Math.round(performance.now() - startedAt),
        data: res.data,
      });
    } catch (err) {
      setResponse({
        error: err.message || String(err),
        timeMs: Math.round(performance.now() - startedAt),
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div data-testid={`apiref-page-${group.slug}-${entry.opSlug}`}>
      <div className="flex items-center gap-1.5 text-sm text-muted-foreground mb-3">
        <Link to="/api-referansi" className="hover:text-foreground">
          {t("apiRef.heading", lang)}
        </Link>
        <ChevronRight className="w-3.5 h-3.5" />
        <Link to={`/api-referansi/${group.slug}`} className="hover:text-foreground">
          {groupTitle}
        </Link>
      </div>

      <div className="flex items-center gap-3 mb-1">
        <Badge variant="outline" className={`font-mono ${METHOD_COLORS[entry.method] || ""}`}>
          {entry.method}
        </Badge>
        <span className="font-mono text-sm text-muted-foreground">{entry.path}</span>
      </div>
      <h1 className="text-2xl font-semibold mb-1">{entryTitle}</h1>
      {(entryDescription || operation?.description || operation?.summary) && (
        <p className="text-sm text-muted-foreground mb-6">
          {entryDescription || operation?.description || operation?.summary}
        </p>
      )}

      {specError && (
        <div className="p-3 mb-6 rounded-md border border-destructive/30 bg-destructive/10 text-sm text-destructive">
          {t("apiRef.specLoadError", lang)}: {specError}
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-8">
        {/* Left: request builder */}
        {operation?.["x-requires-api-update"] && <p className="my-4 text-amber-700" role="status">{lang === "tr" ? "Seçili API sunucusu ortak run başlatma sözleşmesini henüz desteklemiyor. Try it için güncel API sürümünü çalıştırın veya API adresini güncelleyin." : "The selected API server does not yet support unified run startup. Deploy the updated API or select an updated server to use Try it."}</p>}
          <form ref={requestForm} onSubmit={(event) => { event.preventDefault(); handleSend(); }} className="space-y-6 min-w-0">
          <div>
            <FieldLabel name={t("apiRef.baseUrl", lang)} inputId="api-base-url" lang={lang} hint={lang === "tr" ? "Verasist API adresi. /api/v1 yolu otomatik eklenir." : "Verasist API origin. The /api/v1 prefix is added automatically."} />
            <Input id="api-base-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} data-testid="apiref-base-url" />
          </div>
          <div>
            <FieldLabel name={t("apiRef.apiKeyLabel", lang)} inputId="api-secret" lang={lang} hint={entry.tokenAuth ? (lang === "tr" ? "Bu endpoint yalnızca kısa ömürlü session_token kullanır; API anahtarı gönderilmez." : "This endpoint uses only the short-lived session_token; no API key is sent.") : (lang === "tr" ? "Organizasyonunuzun API anahtarı. İstekte X-API-Key başlığı olarak gönderilir." : "Your organization API key, sent in the X-API-Key header.")} />
            <Input
              id="api-secret" type="password" disabled={entry.tokenAuth}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={t("apiRef.apiKeyPlaceholder", lang)}
              data-testid="apiref-api-key"
            />
          </div>

          {(pathParams.length > 0 || queryParams.length > 0) && (
            <div>
              <h3 className="text-sm font-medium mb-2">{t("apiRef.parameters", lang)}</h3>
              <div className="space-y-2">
                {pathParams.map((p) => <SchemaField key={`path-${p.name}`} spec={spec} name={p.name} schema={p.schema || { type: "string" }} required value={pathValues[p.name]} description={p.description} lang={lang} optionalToggle={false} onChange={(value) => setPathValues((current) => ({ ...current, [p.name]: value }))} />)}
                {queryParams.map((p) => <SchemaField key={`query-${p.name}`} spec={spec} name={p.name} schema={p.schema || { type: "string" }} required={p.required} value={queryValues[p.name]} description={p.description} lang={lang} optionalToggle={false} onChange={(value) => setQueryValues((current) => ({ ...current, [p.name]: value }))} />)}
              </div>
            </div>
          )}

          {hasBody && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <h3 className="text-sm font-medium">{t("apiRef.requestBody", lang)}</h3>
                <button
                  type="button"
                  className="text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setBodyText(exampleBody !== null ? JSON.stringify(exampleBody, null, 2) : "")}
                >
                  {t("apiRef.resetExample", lang)}
                </button>
              </div>
              {entry.requestExamples && (
                <div className="flex gap-2 my-3" data-testid="apiref-session-examples">
                  {entry.requestExamples.map((example) => (
                    <Button key={example.label_en} type="button" variant="outline" onClick={() => {
                      let current;
                      try { current = JSON.parse(bodyText || "{}"); } catch (_) { current = {}; }
                      const next = example.replace ? { ...example.body } : { ...current, ...example.body };
                      for (const field of ["phone_number", "target", "channel", "telephony_configuration_id", "channel_configuration_id"]) delete next[field];
                      if (next.run_type === "text") next.request_id ||= crypto.randomUUID();
                      setBodyText(JSON.stringify(next, null, 2));
                    }}>{lang === "tr" ? example.label_tr : example.label_en}</Button>
                  ))}
                </div>
              )}
              {(() => {
                try {
                  const value = JSON.parse(bodyText || "{}");
                  return <ApiSchemaFields spec={spec} schema={requestBodySchema} value={value} lang={lang} onChange={(next) => setBodyText(JSON.stringify(next, null, 2))} />;
                } catch (_) { return <p className="text-sm text-destructive">{t("apiRef.invalidJson", lang)}</p>; }
              })()}
              <details className="mt-4">
                <summary className="cursor-pointer text-xs text-muted-foreground">{lang === "tr" ? "JSON olarak düzenle" : "Edit as JSON"}</summary>
                <Textarea aria-label="JSON" value={bodyText} onChange={(event) => setBodyText(event.target.value)} rows={10} className="font-mono text-xs mt-2" data-testid="apiref-request-body" />
              </details>
            </div>
          )}

          <Button type="submit" disabled={sending || !operation || !!operation?.["x-requires-api-update"]} data-testid="apiref-send-btn">
            {sending ? t("apiRef.sending", lang) : t("apiRef.tryIt", lang)}
          </Button>
        </form>

        {/* Right: curl preview + response */}
        <div className="space-y-6 min-w-0">
          <div>
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-sm font-medium">cURL</h3>
              <button
                type="button"
                className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1"
                onClick={handleCopyCurl}
                data-testid="apiref-copy-curl"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? t("apiRef.copied", lang) : t("apiRef.copyAsCurl", lang)}
              </button>
            </div>
            <pre className="p-4 rounded-lg overflow-x-auto text-xs bg-[#0A0B0F] text-[#C4D4F8]">
              <code>{curlSnippet}</code>
            </pre>
          </div>

          <div>
            <h3 className="text-sm font-medium mb-1">{t("apiRef.response", lang)}</h3>
            {!response ? (
              <p className="text-sm text-muted-foreground">{t("apiRef.noResponseYet", lang)}</p>
            ) : response.error ? (
              <div className="p-3 rounded-md border border-destructive/30 bg-destructive/10 text-sm text-destructive">
                {response.error}
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-4 mb-2 text-sm">
                  <span>
                    {t("apiRef.status", lang)}:{" "}
                    <span
                      className={
                        response.status < 300
                          ? "text-green-600 font-semibold"
                          : response.status < 500
                            ? "text-amber-600 font-semibold"
                            : "text-red-600 font-semibold"
                      }
                    >
                      {response.status}
                    </span>
                  </span>
                  <span>
                    {t("apiRef.latency", lang)}: {response.timeMs}ms
                  </span>
                </div>
                <pre className="p-4 rounded-lg overflow-x-auto text-xs bg-[#0A0B0F] text-[#C4D4F8] max-h-[420px]" data-testid="apiref-response-body">
                  <code>{JSON.stringify(response.data, null, 2)}</code>
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
