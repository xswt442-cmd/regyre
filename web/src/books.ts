export interface Book {
  id: string;
  title: string;
  description: string;
  updatedAt: string;
  baselineBranchId?: string;
  latestAppend?: {
    branchId: string;
    branchName: string;
    eventId: string;
    eventTitle: string;
  } | null;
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
  parentBranchId: string | null;
  forkEventId: string | null;
  hypothesis: string;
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

export interface GraphEdge {
  sourceEventId: string;
  targetEventId: string;
}

export interface CausalEdge extends GraphEdge {
  explanation: string;
}

export interface GraphData {
  book: BookDetail;
  branches: Branch[];
  events: ChronicleEvent[];
  predecessors: GraphEdge[];
  causality: CausalEdge[];
}

export interface BranchDetail {
  branch: Branch;
  events: ChronicleEvent[];
  causality: CausalEdge[];
  activeHypotheses: BranchHypothesis[];
}

interface BranchHypothesis {
  branchId: string;
  branchName: string;
  forkEventId: string;
  hypothesis: string;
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

export interface BatchEventInput extends EventInput {
  key: string;
}

export interface CausalSourceInput {
  eventId?: string;
  key?: string;
}

export interface CausalEdgeInput {
  source: CausalSourceInput;
  targetKey: string;
  explanation: string;
}

export interface AppendEventsInput {
  operationId: string;
  expectedHeadId: string | null;
  events: BatchEventInput[];
  causality: CausalEdgeInput[];
}

export interface AppendEventsResult {
  events: ChronicleEvent[];
  eventIds: Record<string, string>;
  headEventId: string | null;
  causality: CausalEdge[];
}

export interface ForkInput {
  eventId: string;
  name: string;
  hypothesis: string;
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
    (value.latestAppend == null ||
      (isRecord(value.latestAppend) &&
        typeof value.latestAppend.branchId === "string" &&
        typeof value.latestAppend.branchName === "string" &&
        typeof value.latestAppend.eventId === "string" &&
        typeof value.latestAppend.eventTitle === "string")) &&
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
    typeof value.baseline === "boolean" &&
    (value.parentBranchId === null ||
      typeof value.parentBranchId === "string") &&
    (value.forkEventId === null || typeof value.forkEventId === "string") &&
    typeof value.hypothesis === "string"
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

function isGraphEdge(value: unknown): value is GraphEdge {
  return (
    isRecord(value) &&
    typeof value.sourceEventId === "string" &&
    typeof value.targetEventId === "string"
  );
}

function isCausalEdge(value: unknown): value is CausalEdge {
  return (
    isGraphEdge(value) &&
    "explanation" in value &&
    typeof value.explanation === "string"
  );
}

function isGraphData(value: unknown): value is GraphData {
  return (
    isRecord(value) &&
    isBookDetail(value.book) &&
    Array.isArray(value.branches) &&
    value.branches.every(isBranch) &&
    Array.isArray(value.events) &&
    value.events.every(isChronicleEvent) &&
    Array.isArray(value.predecessors) &&
    value.predecessors.every(isGraphEdge) &&
    Array.isArray(value.causality) &&
    value.causality.every(isCausalEdge)
  );
}

function isBranchDetail(value: unknown): value is BranchDetail {
  return (
    isRecord(value) &&
    isBranch(value.branch) &&
    Array.isArray(value.events) &&
    value.events.every(isChronicleEvent) &&
    Array.isArray(value.causality) &&
    value.causality.every(isCausalEdge) &&
    Array.isArray(value.activeHypotheses) &&
    value.activeHypotheses.every((entry: unknown) =>
      isRecord(entry) &&
      typeof entry.branchId === "string" &&
      typeof entry.branchName === "string" &&
      typeof entry.forkEventId === "string" &&
      typeof entry.hypothesis === "string"
    )
  );
}

function isAppendEventResult(value: unknown): value is AppendEventResult {
  return (
    isRecord(value) &&
    isChronicleEvent(value.event) &&
    (value.headEventId === null || typeof value.headEventId === "string")
  );
}

function isAppendEventsResult(
  value: unknown,
): value is AppendEventsResult {
  return (
    isRecord(value) &&
    Array.isArray(value.events) &&
    value.events.every(isChronicleEvent) &&
    isRecord(value.eventIds) &&
    Object.values(value.eventIds).every(
      (eventId) => typeof eventId === "string",
    ) &&
    (value.headEventId === null || typeof value.headEventId === "string") &&
    Array.isArray(value.causality) &&
    value.causality.every(isCausalEdge)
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

export async function fetchGraph(
  bookId: string,
  signal?: AbortSignal,
): Promise<GraphData> {
  const payload = await requestJson(
    `/api/books/${encodeURIComponent(bookId)}/graph`,
    { method: "GET" },
    signal,
  );
  if (!isGraphData(payload)) {
    throw new Error("关系图接口返回的数据格式不正确。");
  }
  return payload;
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

export async function appendEvents(
  bookId: string,
  branchId: string,
  input: AppendEventsInput,
): Promise<AppendEventsResult> {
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

  if (!isAppendEventsResult(payload)) {
    throw new Error("保存批次接口返回的数据格式不正确。");
  }

  return payload;
}

export async function forkBranch(
  bookId: string,
  parentBranchId: string,
  input: ForkInput,
): Promise<Branch> {
  const payload = await requestJson(
    `/api/books/${encodeURIComponent(bookId)}/branches/${encodeURIComponent(parentBranchId)}/forks`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );

  if (!isBranch(payload)) {
    throw new Error("创建分支接口返回的数据格式不正确。");
  }

  return payload;
}

export function safeHttpUrl(value: string | undefined): string | null {
  if (!value) {
    return null;
  }

  try {
    const url = new URL(value.trim());

    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }

    return url.toString();
  } catch (error) {
    if (error instanceof TypeError) {
      return null;
    }

    throw error;
  }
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
      case "outside_history":
        return "因果来源不在当前分支或本批事件中。草稿仍在，请修正后重试。";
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
