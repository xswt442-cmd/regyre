export interface Book {
  id: string;
  title: string;
  description: string;
  updatedAt: string;
}

interface BooksResponse {
  books: Book[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isBook(value: unknown): value is Book {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.description === "string" &&
    typeof value.updatedAt === "string"
  );
}

function isBooksResponse(value: unknown): value is BooksResponse {
  return (
    isRecord(value) &&
    Array.isArray(value.books) &&
    value.books.every(isBook)
  );
}

export async function fetchBooks(signal: AbortSignal): Promise<Book[]> {
  const response = await fetch("/api/books", {
    headers: {
      Accept: "application/json",
    },
    signal,
  });

  if (!response.ok) {
    throw new Error(`本地服务返回了 ${response.status}。`);
  }

  let payload: unknown;

  try {
    payload = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error("书架接口返回了无法解析的数据。");
    }

    throw error;
  }

  if (!isBooksResponse(payload)) {
    throw new Error("书架接口返回的数据格式不正确。");
  }

  return payload.books;
}
