// The whole API behind one serverless function. Boots once per instance and reuses the
// connection pool and clients across requests.
import { boot } from "../agent/src/context.js";

let booted: ReturnType<typeof boot> | null = null;

async function handle(request: Request): Promise<Response> {
  booted ??= boot().catch((err) => {
    booted = null;
    throw err;
  });
  const { app } = await booted;
  return app.fetch(unrewritten(request));
}

// The rewrite to this function adds its :path* capture as ?path=. Left in, it shows up in every
// x402 resource URL an agent or directory reads, so it comes off when it only repeats the path.
function unrewritten(request: Request): Request {
  const url = new URL(request.url);
  const captured = url.searchParams.get("path");
  if (captured === null || !url.pathname.endsWith(`/${captured}`)) return request;
  url.searchParams.delete("path");
  return new Request(url, request);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const DELETE = handle;
export const OPTIONS = handle;
