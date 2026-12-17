import { loadCatalog } from "../_shared/catalog.ts";
import { failure } from "../_shared/server.ts";
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};
Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers });
  if (request.method !== "GET") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405, headers: { ...headers, "Cache-Control": "no-store", Allow: "GET, OPTIONS" },
    });
  }
  try {
    const products = await loadCatalog();
    return new Response(JSON.stringify({ ready: true, products }), { headers });
  } catch (error) { return failure(error); }
});
