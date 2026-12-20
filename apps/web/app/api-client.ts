export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const defaultApiRequestTimeoutMs = 15000;

interface ApiRequestOptions {
  timeoutMs?: number;
}

export async function getJson<TResponse>(
  url: string,
  options: ApiRequestOptions = {},
): Promise<TResponse> {
  const response = await fetchWithTimeout(
    url,
    {
      credentials: 'include',
    },
    options.timeoutMs,
  );

  return readJsonResponse<TResponse>(response);
}

export async function postJson<TResponse>(
  url: string,
  body?: unknown,
  options: ApiRequestOptions = {},
): Promise<TResponse> {
  return sendJson<TResponse>('POST', url, body, options);
}

export async function putJson<TResponse>(
  url: string,
  body?: unknown,
  options: ApiRequestOptions = {},
): Promise<TResponse> {
  return sendJson<TResponse>('PUT', url, body, options);
}

async function sendJson<TResponse>(
  method: 'POST' | 'PUT',
  url: string,
  body: unknown,
  options: ApiRequestOptions,
): Promise<TResponse> {
  const init: RequestInit = {
    method,
    headers: {
      'Content-Type': 'application/json',
    },
    credentials: 'include',
  };

  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }

  const response = await fetchWithTimeout(url, init, options.timeoutMs);

  return readJsonResponse<TResponse>(response);
}

export async function deleteJson<TResponse>(
  url: string,
  options: ApiRequestOptions = {},
): Promise<TResponse> {
  const response = await fetchWithTimeout(
    url,
    {
      method: 'DELETE',
      credentials: 'include',
    },
    options.timeoutMs,
  );

  return readJsonResponse<TResponse>(response);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = defaultApiRequestTimeoutMs,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new ApiClientError('请求超时，请检查 API 服务、数据库连接或稍后重试。', 0);
    }

    throw new ApiClientError('无法连接服务器，请检查 API 服务是否正在运行。', 0);
  } finally {
    window.clearTimeout(timeout);
  }
}

async function readJsonResponse<TResponse>(response: Response): Promise<TResponse> {
  const payload = (await response.json().catch(() => null)) as unknown;

  if (response.ok) {
    return payload as TResponse;
  }

  const errorMessage = readErrorMessage(payload);
  if (response.status >= 500 && (!errorMessage || errorMessage === 'Internal server error')) {
    throw new ApiClientError(
      '服务器内部错误，请检查 Next.js API Route 和数据库连接。',
      response.status,
    );
  }

  throw new ApiClientError(errorMessage ?? `请求失败：${response.status}`, response.status);
}

function readErrorMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const message = (payload as { message?: unknown }).message;

  if (Array.isArray(message)) {
    return message.join('；');
  }

  return typeof message === 'string' ? message : null;
}
