---
"loopzero-agents": patch
---

`AuthProvider.ensureFresh` fails on the first attempt with "the credential expired and has no refresh token: log in again" when an OAuth credential stored without a refresh token has expired. It reported a generic "failure refreshing the credential". `writeCredential` and `persistOAuthTokens` from `loopzero-agents/auth` store such a credential with its expiry (#26).
