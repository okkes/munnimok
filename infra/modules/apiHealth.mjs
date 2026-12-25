import { localAwareFetch } from './insecure-fetch.mjs';

// asked the way a phone reaches the api, through the public host: a route that is not up counts as silent too
export async function apiAnswers(stack, fetchImpl = localAwareFetch) {
  try {
    const res = await fetchImpl(`${stack.urls.api}/health/ready`, { signal: AbortSignal.timeout(10000) });
    return res.ok;
  } catch {
    return false;
  }
}
