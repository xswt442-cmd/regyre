export interface Book {
  id: string;
  title: string;
  description: string;
  updatedAt: string;
  baselineBranchId?: string;
}

export interface BookDetail extends Book {
  baselineBranchId: string;
}

export interface Branch {
  id: string;
  bookId: string;
  name: string;
  headEventId: string | null;
  baseline: boolean;
}

export interface Source {
  label: string;
  url?: string;
}

export interface ChronicleEvent {
  id: string;
  branchId: string;
  predecessorId: string | null;
  title: string;
  body: string;
  displayTime?: string;
  sources: Source[];
  kind: string;
}

export interface BranchDetail {
  branch: Branch;
  events: ChronicleEvent[];
}

export interface EventInput {
  title: string;
  body: string;
  displayTime?: string;
  sources: Source[];
}

export interface AppendEventInput {
  operationId: string;
  expectedHeadId: string | null;
  event: EventInput;
}

export interface AppendEventResult {
  event: ChronicleEvent;
  headEventId: string | null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly currentHeadId: string | null;

  constructor(
    message: string,
    status: number,
    code: string,
    currentHeadId: string | null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.currentHeadId = currentHeadId;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isSource(value: unknown): value is Source {
  return (
    isRecord(value) &&
    typeof value.label === "string" &&
    (value.url === undefined || typeof value.url === "string")
  );
}

function isBook(value: unknown): value is Book {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.description === "string" &&
    typeof value.updatedAt === "string" &&
    (value.baselineBranchId === undefined ||
      typeof value.baselineBranchId === "string")
  );
}

function isBookDetail(value: unknown): value is BookDetail {
  return isBook(value) && typeof value.baselineBranchId === "string";
}

function isBooksResponse(
  value: unknown,
): value is { books: Book[] } {
  return (
    isRecord(value) &&
    Array.isArray(value.books) &&
    value.books.every(isBook)
  );
}

function isBranch(value: unknown): value is Branch {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.bookId === "string" &&
    typeof value.name === "string" &&
    (value.headEventId === null || typeof value.headEventId === "string") &&
    typeof value.baseline === "boolean"
  );
}

function isBranchesResponse(
  value: unknown,
): value is { branches: Branch[] } {
  return (
    isRecord(value) &&
    Array.isArray(value.branches) &&
    value.branches.every(isBranch)
  );
}

function isChronicleEvent(value: unknown): value is ChronicleEvent {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.branchId === "string" &&
    (value.predecessorId === null ||
      typeof value.predecessorId === "string") &&
    typeof value.title === "string" &&
    typeof value.body === "string" &&
    (value.displayTime === undefined ||
      typeof value.displayTime === "string") &&
    Array.isArray(value.sources) &&
    value.sources.every(isSource) &&
    typeof value.kind === "string"
  );
}

function isBranchDetail(value: unknown): value is BranchDetail {
  return (
    isRecord(value) &&
    isBranch(value.branch) &&
    Array.isArray(value.events) &&
    value.events.every(isChronicleEvent)
  );
}

function isAppendEventResult(value: unknown): value is AppendEventResult {
  return (
    isRecord(value) &&
    isChronicleEvent(value.event) &&
    (value.headEventId === null || typeof value.headEventId === "string")
  );
}

function isErrorPayload(
  value: unknown,
): value is {
  error: string;
  code: string;
  currentHeadId?: string | null;
} {
  return (
    isRecord(value) &&
    typeof value.error === "string" &&
    typeof value.code === "string" &&
    (value.currentHeadId === undefined ||
      value.currentHeadId === null ||
      typeof value.currentHeadId === "string")
  );
}

function errorCodeForStatus(status: number): string {
  switch (status) {
    case 400:
      return "invalid";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 409:
      return "conflict";
    case 500:
    case 502:
    case 503:
    case 504:
      return "unavailable";
    default:
      return "http_error";
  }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) {
      if (!response.ok) {
        return {
          error: text,
          code: errorCodeForStatus(response.status),
        };
      }

      throw new Error("本地服务返回了无法解析的数据。");
    }

    throw error;
  }
}

async function requestJson(
  path: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetch(path, {
    ...init,
    headers: {
      Accept: "application/json",
      ...init.headers,
    },
    signal,
  });
  const payload = await readJson(response);

  if (!response.ok) {
    if (isErrorPayload(payload)) {
      throw new ApiError(
        payload.error,
        response.status,
        payload.code,
        payload.currentHeadId ?? null,
      );
    }

    throw new ApiError(
      `本地服务返回了 ${response.status}。`,
      response.status,
      "http_error",
      null,
    );
  }

  return payload;
}

export async function fetchBooks(signal?: AbortSignal): Promise<Book[]> {
  const payload = await requestJson(
    "/api/books",
    {
      method: "GET",
    },
    signal,
  );

  if (!isBooksResponse(payload)) {
    throw new Error("书架接口返回的数据格式不正确。");
  }

  return payload.books;
}

export async function fetchBook(
  bookId: string,
  signal?: AbortSignal,
): Promise<BookDetail> {
  const payload = await requestJson(
    `/api/books/${encodeURIComponent(bookId)}`,
    {
      method: "GET",
    },
    signal,
  );

  if (!isBookDetail(payload)) {
    throw new Error("史书接口返回的数据格式不正确。");
  }

  return payload;
}

export async function createBook(
  title: string,
  description: string,
): Promise<BookDetail> {
  const payload = await requestJson("/api/books", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ title, description }),
  });

  if (!isBookDetail(payload)) {
    throw new Error("建书接口返回的数据格式不正确。");
  }

  return payload;
}

export async function fetchBranches(
  bookId: string,
  signal?: AbortSignal,
): Promise<Branch[]> {
  const payload = await requestJson(
    `/api/books/${encodeURIComponent(bookId)}/branches`,
    {
      method: "GET",
    },
    signal,
  );

  if (!isBranchesResponse(payload)) {
    throw new Error("分支接口返回的数据格式不正确。");
  }

  return payload.branches;
}

export async function fetchBranch(
  bookId: string,
  branchId: string,
  signal?: AbortSignal,
): Promise<BranchDetail> {
  const payload = await requestJson(
    `/api/books/${encodeURIComponent(bookId)}/branches/${encodeURIComponent(branchId)}`,
    {
      method: "GET",
    },
    signal,
  );

  if (!isBranchDetail(payload)) {
    throw new Error("分支正文接口返回的数据格式不正确。");
  }

  return payload;
}

export async function appendEvent(
  bookId: string,
  branchId: string,
  input: AppendEventInput,
): Promise<AppendEventResult> {
  const payload = await requestJson(
    `/api/books/${encodeURIComponent(bookId)}/branches/${encodeURIComponent(branchId)}/events`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );

  if (!isAppendEventResult(payload)) {
    throw new Error("保存事件接口返回的数据格式不正确。");
  }

  return payload;
}

export function getRequestErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "conflict":
        return error.currentHeadId
          ? "分支末尾已经变化。草稿仍在，读取最新末尾后再保存。"
          : "这次保存的操作编号与已有内容冲突。请检查草稿后重试。";
      case "not_found":
        return "请求的史书、分支或事件不存在。";
      case "invalid":
        return `提交内容未通过服务端校验。${error.message}`;
      case "unavailable":
        return "本地服务暂时不可用。检查服务与数据库连接后重试。";
      case "forbidden":
        return "请求来源未被本地服务接受。请使用回环地址打开页面。";
      default:
        return `本地服务返回错误。${error.message}`;
    }
  }

  if (error instanceof TypeError) {
    return "无法连接本地服务。检查服务后重试。";
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return "操作失败，请重试。";
}
