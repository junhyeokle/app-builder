# Research: keyless integrations for an Expo app builder (as of 2026-12-01)

> **기록 문서 (2026-12-11 표시)** — 2026-12-01 조사다. 지금은 키가 필요 없는 공개 서비스만 생성 앱에서 허용된다. 키가 필요한 것은 아직이다 (`generator/lib/capabilities.js`).

Method caveat: web search only, no page fetching. Everything comes from search-result excerpts of official pages; re-check numbers on live pages. (inf.) = my inference, not sourced.

## 1. Competitors

| Product | Built-in, no key | Connect account | Pasted key | Billing |
|---|---|---|---|---|
| Lovable | AI connector, auto per-project LOVABLE_API_KEY (https://docs.lovable.dev/integrations/ai). Built-in payments: Lovable provisions Stripe/Paddle account, paid plan (https://docs.lovable.dev/features/payments) | n/s | Own Stripe via "Connect Stripe" form, stored as backend secret (https://docs.lovable.dev/integrations/stripe) | One credit balance for build, backend, AI; monthly AI grant described as temporary (https://docs.lovable.dev/features/project-usage); Stripe Billing meters tokens (https://stripe.com/customers/lovable) |
| Replit | AI Integrations (OpenAI/Anthropic, managed creds) and "Agent services" (https://docs.replit.com/features/integrations/replit-ai-integrations, https://docs.replit.com/replitai/integrations) | Connectors, sign in once | BYO key allowed, provider bills directly | Provider public rate against Replit credits, paid plans only, budget limits (https://docs.replit.com/billing/ai-billing) |
| Bolt | Bolt Cloud is Supabase-backed (https://supabase.com/blog/bolt-cloud-launch) | n/s | Stripe: "Add Stripe API Key"; webhooks auto-handled, uses edge functions (https://support.bolt.new/integrations/stripe) | not found |
| Base44 | Built-ins (Invoke LLM, SendEmail, image gen), no keys, integration credits (https://docs.base44.com/Integrations/Using-integrations) | n/s | Stripe/Twilio via backend functions + per-app Secrets, Builder plan+ | Integration credits |
| Rork | Local notifications; FAQ conflicts on push (https://docs.rork.com/faq/integrations) | RevenueCat: authorize Rork + App Store Connect API key (https://docs.rork.com/payment-guides/revenuecat) | Supabase/Firebase manual | not found |
| FlutterFlow | none for Stripe/push | n/s | Stripe secret key (https://docs.flutterflow.io/integrations/payments/stripe); push needs own Firebase (Blaze) + APNs key (https://docs.flutterflow.io/concepts/notifications/push-notifications/) | n/a |
| Bubble | none | n/s | Stripe Connect Marketplace plugin, 3 keys per mode (https://cranford-tech.gitbook.io/stripe-connect-marketplace/getting-started/configuring-api-keys) | n/a |

Pattern: keyless = features where the platform owns the provider account (AI, email), metered as credits. Payments, push, social login still need the user's own account (pasted or OAuth).
Not confirmed: v0, a0.dev, Create/Anything, Glide, Adalo (nothing usable found).

## 2. Per feature

### Maps
| Approach | User does | Platform builds/pays | Web preview | Caveat | Source |
|---|---|---|---|---|---|
| expo-maps: Apple Maps iOS (no key), Google Maps Android (key in app.json, dev build) | nothing if platform bakes in restricted key | Google Cloud project, key per build | No (native, dev build) (inf.) | SDK 57 page marked alpha; iOS 17+; Google iOS unsupported | https://docs.expo.dev/versions/v57.0.0/sdk/maps/ |
| MapLibre + OpenFreeMap | nothing | nothing initially | MapLibre GL JS works on web (inf.) | No key/limits on public instance; ToS "as-is", may change/end; commercial use not explicit | https://openfreemap.org/tos/ |
| OSM standard tile server | nothing | nothing | yes | Heavy-use apps forbidden without permission; bulk/offline barred | https://operations.osmfoundation.org/policies/tiles/ |
| Kakao Map JS SDK in WebView | register JS key + domain (or platform does) | platform owns key | yes | Needs JavaScript key with registered domains; unregistered gives -401; WebView/local-HTML origin behavior unconfirmed | https://developers.kakao.com/docs/en/kakaomap/common |

### Payments
| Approach | User does | Platform builds | Web preview | Caveat | Source |
|---|---|---|---|---|---|
| Stripe Connect Express (onboarding links, no keys) | KYC | Connect platform, onboarding, webhooks | yes via Checkout link (inf.) | Country fixed at creation; cross-border payout 0.25%, listed regions only; Korean accounts NOT confirmed | https://docs.stripe.com/connect/express-accounts , https://docs.stripe.com/connect/cross-border-payouts |
| Toss Payments 지급대행 | seller KYC/registration | Platform contract: 300,000 KRW/mo up to 1,000 payouts, then 100 KRW each; review 1-3 business days | yes (inf.) | Open-market platforms not licensed as e-financial cannot pay sellers directly; KRW only | https://www.tosspayments.com/blog/articles/53693 |
| PortOne partner settlement | seller onboarding | platform integration | yes (inf.) | PortOne blog: platforms mediating settlement may need PG registration (1bn KRW capital cited); PortOne says its structure avoids this (marketing, not legal advice) | https://blog.portone.io/partner-settlement-lawinfo/ |
| Digital goods | n/a | n/a | n/a | Unlocking features/subscriptions/premium content must use IAP (3.1.1); physical goods/services other methods (3.1.3) | https://developer.apple.com/app-store/review/guidelines/ |
| RevenueCat | connect App Store Connect key | as Rork | no | native only; dev build + TestFlight | https://docs.rork.com/payment-guides/revenuecat |

App owner must still be an onboarded merchant; no source says a platform can take payments for a user without being a payment facilitator/licensed settlement party.

### Push
Expo push service. User does nothing if platform owns credentials. Platform: one Firebase project (service-account JSON uploaded to EAS) + one iOS push key (needs Apple Developer account; one key serves many apps; revocation breaks all). Web preview: no. Expo Go has not supported push since SDK 53. Sources: https://docs.expo.dev/app-signing/managed-credentials/ , https://docs.expo.dev/push-notifications/push-notifications-setup/ . Whether FCM can be shared across package names: unconfirmed.

### Social login
Supabase Kakao = browser OAuth; platform-owned Kakao app + callback URL; `account_email` needs Kakao Biz App (https://supabase.com/docs/guides/auth/social-sign-in/auth-kakao). Google/Apple native via signInWithIdToken, dev build (https://supabase.com/docs/guides/auth/quickstarts/with-expo-react-native-social-sign-in). Shared platform OAuth client permissibility: unconfirmed; consent screen would show platform name, review covers all apps (inf.).

### AI in generated apps
Platform LLM gateway, per-app token, quota, credit billing. Precedent: Lovable and Replit (links in section 1). Web preview: yes.

### Storage / email / SMS / public data
Platform proxy with shared key + per-app quota. Base44 SendEmail built-in with credit metering. No provider resale-terms sources found.

## 3. Server options
| Option | Cost/limits | Source |
|---|---|---|
| Supabase Edge Functions per project | 500k invocations/mo Free, 2M Pro, $2/M overage; 100 secrets/project; 2 s CPU, 256 MB; function-count limit sources conflict | https://supabase.com/docs/guides/functions/pricing , https://supabase.com/docs/guides/functions/limits |
| Cloudflare Workers for Platforms | $25/mo, 20M requests + 60M CPU ms included, $0.30/M over; 1,000 scripts included then $0.02 each | https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/platform/pricing/ |
| One platform gateway, per-app tokens | own hosting (not researched) | n/a |
Security (inf.): provider keys only in gateway/functions, never in bundle; app holds revocable per-app token; per-app quotas/rate limits cap platform bill. Convex not researched.

## 4. Expo preview
Push: no Expo Go since SDK 53 (sourced). Maps expo-maps: dev build + Android key (sourced); web preview behavior inferred. Hosted-link payments, AI, storage, email are server-side so preview can show them (inf.). Other native modules not verified.

## Ranked build order
1. AI gateway (per-app tokens, quota, credits): competitor precedent, platform owns provider account, previews on web.
2. Single platform proxy for email/upload/public-data, reusing gateway token+quota code.
3. Keyless maps: MapLibre + OpenFreeMap, Kakao WebView fallback for Korean data; check OpenFreeMap terms first. expo-maps later (dev build only).
4. Social login: Kakao first with platform-owned OAuth app.
5. Push: one shared Firebase project + iOS key, dev builds only.
6. Payments last: Toss payout agent or Stripe Connect onboarding link; KYC/legal is main cost; keep digital goods out (Apple IAP).

## Could not confirm
- Stripe Connect onboarding for Korean businesses
- PortOne sub-merchant mechanics; legal position of platform-mediated settlement
- Shared OAuth client permissibility (Google, Kakao, Apple)
- One Firebase project across many package names
- Kakao Map WebView/local-HTML origin behavior; Naver Maps terms
- OpenFreeMap commercial-use wording
- Bolt and Rork billing; v0, a0.dev, Create, Glide, Adalo entirely
- Expo Go / web preview support per native module
- Replit plan requirements (pages conflict)
- Convex; RevenueCat pricing
- No 2026-dated pricing pages confirmed; Lovable/Replit pages ~140 days old
