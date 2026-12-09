import { createRequire } from "node:module"
import { config } from "../../config/index.ts"
import { getFhirClientState } from "./auth.ts"

const
   // fhirclient 3.x ships broken ESM (extensionless relative imports) — load the working CJS build.
   { smart: makeSmart } = createRequire(import.meta.url)("fhirclient/node") as typeof import("fhirclient/node"),
   // Dummy request/response: the NodeAdapter only touches them for session/redirect flows we never use.
   smart = makeSmart({ headers: {}, socket: {} } as never, {} as never),

   absoluteUrl = (url: string): string =>
      /^https?:\/\//i.test(url) ? url : `${config.fhirServerUrl.replace(/\/$/, "")}/${url.replace(/^\//, "")}`

/** Creates a fhirclient instance from the backend's ready-to-spread handoff state (live token). */
export const createFhirClient = (): FhirClient => smart.client(getFhirClientState())

/**
 * Performs an authenticated raw FHIR request without fhirclient's content decoding, so native
 * (non-JSON) bodies stay unconsumed and exact bytes are preserved. Accept mirrors fhirclient's
 * JSON default; the current getter-backed token supplies Authorization. Returns status/headers/body.
 */
export const rawFhirRequest = async (
   url: string, signal: AbortSignal | undefined, init?: RawRequestInit,
): Promise<RawFhirResponse> => {
   const
      auth = createFhirClient().getAuthorizationHeader(),
      headers: Record<string, string> = { accept: "application/json", ...init?.headers }
   if (auth) headers.authorization = auth
   const res = await fetch(absoluteUrl(url), {
      method: init?.method ?? "GET", ...(init?.body !== undefined && { body: init.body }),
      headers, signal, redirect: "follow",
   })
   return { status: res.status, headers: res.headers, body: res.body }
}
