import fhirStarter from "@fhirstarter/backend"
import { config } from "../../config/index.ts"
import { log } from "../../log.ts"
import { getRequestedScopes } from "../model/definitions.ts"
import { scopeSignature } from "./scopes.ts"

let
   starter: Provider | undefined,
   onScopeChange: (() => void) | undefined,
   jwksJson: string | undefined

const NO_AUTH_TOKEN: AuthToken = { token_type: "bearer", access_token: undefined, expires_in: undefined, scope: undefined }

/** Registers the callback invoked after a token refresh materially changes the granted backend scopes. */
export const setScopeChangeHandler = (handler: () => void): void => {
   onScopeChange = handler
}

const makeStarter = (scopes: string[]): Promise<Provider> =>
   fhirStarter({
      serverUrl: config.fhirServerUrl,
      clientId: config.fhirClientId,
      privateKey: config.fhirActiveKey.privateKey,
      tokenEndpointUrl: config.fhirTokenEndpoint,
      scopes,
      keyId: config.fhirActiveKey.kid,
      retiredKeys: config.fhirRetiredKeys.map(({ privateKey, kid }) => ({ key: privateKey, keyId: kid })),
      ...(config.fhirJwksUrl && { jwksUrl: config.fhirJwksUrl }),
   })

const subscribeScopeWatch = (active: Provider): void => {
   let signature = scopeSignature(active.tokenResponse().scope)
   active.onRefresh(() => {
      const next = scopeSignature(active.tokenResponse().scope)
      if (next === signature) return
      signature = next
      log.info("🔑 Granted scopes changed after token refresh — re-evaluating tools")
      try { onScopeChange?.() }
      catch (err) { log.error("📋 Registration refresh failed after scope change:", err instanceof Error ? err.message : err) }
   })
}

/** Initialises the single fhirStarter provider and acquires the first token. Call once at startup. No-op when auth is disabled. */
export const startAuth = async (): Promise<void> => {
   if (!config.authEnabled) return
   log.debug(`🔑 Requesting scopes: ${getRequestedScopes().join(", ")}`)
   starter = await makeStarter(getRequestedScopes())
   log.info("🔑 Auth started — token acquired")
   log.debug(`🔑 Granted scope: ${starter.tokenResponse().scope ?? "(none)"}`)
   subscribeScopeWatch(starter)
}

/**
 * Re-acquires a token for changed scopes on the single provider. On success `commit` runs with the
 * new token visible; on failure the current scopes/definitions/catalog stay untouched. Returns success.
 */
export const reloadScopes = async (scopes: string[], commit: () => void): Promise<boolean> => {
   if (!config.authEnabled || !starter) { commit(); return true }
   try {
      await starter.applyScopes(scopes)
   } catch (err) {
      log.error("🔑 Scope reload failed — keeping current scopes/tools:", err instanceof Error ? err.message : err)
      return false
   }
   commit()
   log.info("🔑 Auth reloaded with new scopes")
   return true
}

/** Returns the getter-backed token response object. Reflects the current valid token, or an unauthenticated token when auth is disabled. */
export const getTokenResponse = (): AuthToken => starter?.tokenResponse() ?? NO_AUTH_TOKEN

/** Backend's ready-to-spread `FHIR.client(...)` state (live token). Falls back to an unauthenticated state when auth is disabled. */
export const getFhirClientState = (): FhirClientState =>
   starter?.fhirClient ?? { serverUrl: config.fhirServerUrl, tokenResponse: NO_AUTH_TOKEN }

/** Express GET handler serving the config-derived JWKS (active + retired keys). Cached after the first request. */
export const jwksHandler = async (_req: Req, res: Res): Promise<void> => {
   jwksJson ??= JSON.stringify(await fhirStarter.getJwks({
      serverUrl: config.fhirServerUrl,
      clientId: config.fhirClientId,
      privateKey: config.fhirActiveKey.privateKey,
      tokenEndpointUrl: config.fhirTokenEndpoint,
      scopes: getRequestedScopes(),
      keyId: config.fhirActiveKey.kid,
      retiredKeys: config.fhirRetiredKeys.map(({ privateKey, kid }) => ({ key: privateKey, keyId: kid })),
      ...(config.fhirJwksUrl && { jwksUrl: config.fhirJwksUrl }),
   }))
   res.set("Cache-Control", "public, max-age=3600").type("application/json").send(jwksJson)
}
