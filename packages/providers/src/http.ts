export class ProviderError extends Error {
  constructor(
    message: string,
    readonly opts: {
      provider: string;
      status?: number;
      /** Vale a pena tentar de novo (timeout, 429, 5xx). */
      retryable: boolean;
      /** Falha de entrega ao destinatário (número inexistente, e-mail rejeitado). */
      deliveryFailure?: boolean;
      body?: unknown;
    },
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface FetchJsonOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  provider: string;
  /** Corpo já serializado (form-urlencoded etc). */
  rawBody?: string;
}

export async function fetchJson<T = unknown>(url: string, opts: FetchJsonOptions): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error("timeout")), opts.timeoutMs ?? 20_000);
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? (opts.body || opts.rawBody ? "POST" : "GET"),
      headers: {
        accept: "application/json",
        ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
        ...opts.headers,
      },
      body: opts.rawBody ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      signal: ctrl.signal,
    });
  } catch (err) {
    throw new ProviderError(`${opts.provider}: falha de rede (${(err as Error).message})`, {
      provider: opts.provider,
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data: unknown = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* corpo não-JSON */
  }
  if (!res.ok) {
    throw new ProviderError(`${opts.provider}: HTTP ${res.status} ${text.slice(0, 300)}`, {
      provider: opts.provider,
      status: res.status,
      retryable: res.status === 429 || res.status >= 500,
      body: data,
    });
  }
  return data as T;
}
