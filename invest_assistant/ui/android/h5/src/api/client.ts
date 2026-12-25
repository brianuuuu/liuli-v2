export const tokenStorageKey = "liuli.mobile.auth.token";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** 后端返回的业务错误说明。 */
    readonly detail?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function readErrorDetail(response: Response) {
  try {
    const payload = await response.clone().json();
    const detail = (payload as { detail?: unknown })?.detail;
    const message = detail && typeof detail === "object" && "message" in detail ? detail.message : detail;
    return typeof message === "string" ? message.trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

type QueryValue = string | number | boolean | null | undefined;

function buildUrl(path: string, query?: Record<string, QueryValue>) {
  const origin = window.location.origin === "null" ? "http://localhost" : window.location.origin;
  const url = new URL(path, origin);
  Object.entries(query ?? {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  });
  return url.toString();
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  query?: Record<string, QueryValue>,
  signal?: AbortSignal
): Promise<T> {
  const token = window.localStorage.getItem(tokenStorageKey);
  const response = await fetch(buildUrl(path, query), {
    method,
    headers: {
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal
  });

  const renewedToken = response.headers.get("X-Access-Token");
  if (renewedToken) {
    window.localStorage.setItem(tokenStorageKey, renewedToken);
  }

  if (response.status === 401) {
    window.localStorage.removeItem(tokenStorageKey);
    window.dispatchEvent(new CustomEvent("liuli:unauthorized"));
  }
  if (!response.ok) {
    throw new ApiError(`请求失败（${response.status}）`, response.status, await readErrorDetail(response));
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export function createApiClient() {
  return {
    get<T>(path: string, query?: Record<string, QueryValue>, signal?: AbortSignal) {
      return request<T>("GET", path, undefined, query, signal);
    },
    post<T>(path: string, body?: unknown) {
      return request<T>("POST", path, body);
    },
    put<T>(path: string, body?: unknown) {
      return request<T>("PUT", path, body);
    },
    delete<T>(path: string) {
      return request<T>("DELETE", path);
    }
  };
}

export const apiClient = createApiClient();
