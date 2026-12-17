import assert, { deepEqual as assertEquals } from 'node:assert/strict';

Deno.test('public catalog uses the database, preserves JSON responses and falls back only before cutover', async () => {
  const realFetch = fetch;
  const serve = Deno.serve;
  const environment = {
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
    APPS_SCRIPT_ORDER_ENDPOINT: 'https://script.google.com/macros/s/configured/exec',
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, Deno.env.get(key)]));
  for (const [key, value] of Object.entries(environment)) Deno.env.set(key, value);
  let handler: (request: Request) => Promise<Response>;
  Deno.serve = ((h: typeof handler) => { handler = h; }) as typeof Deno.serve;
  let products: object[] | null = [{ id: '1', name: '<img onerror=alert(1)>' }];
  let legacyReads = 0;
  let rpcError = false;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/rpc/read_storefront_catalog') {
      assertEquals(init?.method, 'POST');
      if (rpcError) return Response.json({}, { status: 500 });
      return Response.json(products);
    }
    assertEquals(url.hostname, 'script.google.com');
    assert(url.pathname.includes('/configured/'));
    legacyReads++;
    return new Response('receiveTrikonicProducts({"ready":true,"products":[{"id":"old"}]});');
  };
  try {
    await import('../public-catalog/index.ts');
    const request = () => new Request('https://backend.test?endpoint=http://127.0.0.1');
    const response = await handler!(request());
    assertEquals(response.status, 200);
    assert(response.headers.get('content-type')?.startsWith('application/json'));
    assertEquals(response.headers.get('x-content-type-options'), 'nosniff');
    assertEquals((await response.json()).products, products);
    products = [];
    assertEquals((await (await handler!(request())).json()).products, []);
    assertEquals(legacyReads, 0);
    rpcError = true;
    assertEquals((await handler!(request())).status, 503);
    assertEquals(legacyReads, 0);
    rpcError = false;
    products = null;
    assertEquals((await (await handler!(request())).json()).products, [{ id: 'old' }]);
    assertEquals(legacyReads, 1);
    assertEquals((await handler!(new Request('https://backend.test', { method: 'POST' }))).status, 405);
  } finally {
    globalThis.fetch = realFetch;
    Deno.serve = serve;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
});
