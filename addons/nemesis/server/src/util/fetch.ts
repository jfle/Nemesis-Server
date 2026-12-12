/** A structurally compatible `fetch`, so tests can inject a fake. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
