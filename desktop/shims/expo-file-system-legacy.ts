import { fromBase64 } from "../bytes";
import { files } from "../host";

export const FileSystemUploadType = { BINARY_CONTENT: 0 };
const LONGEST = 120_000;

export async function uploadAsync(url: string, uri: string, { httpMethod, headers }: { httpMethod: string; uploadType: number; headers: Record<string, string> }): Promise<{ status: number; body: string }> {
  const body = fromBase64(await files.read(uri));
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), LONGEST);
  try {
    const res = await fetch(url, { method: httpMethod, headers, body: body as never, signal: stop.signal });
    return { status: res.status, body: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}
