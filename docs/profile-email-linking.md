# Profile email linking

Mobile OTP authenticates the existing User. Google Identity Services supplies a credential used to verify the email on that User.

1. In Google Cloud Console, configure the consent screen and create an OAuth client of type **Web application**. Register the exact application origins under Authorized JavaScript origins, including the development origin if needed. Set GOOGLE_EMAIL_CLIENT_ID to the client ID. The JavaScript popup callback needs no redirect URI or client secret.
2. Set NEXTAUTH_URL to the origin customers use. Linking accepts same-origin JSON requests and requires a mobile OTP completed within the last ten minutes. Each Google nonce is consumed once and bound to the OTP-authenticated session.
3. For Google accounts with third-party email addresses, configure an authenticated TLS SMTP URL in EMAIL_VERIFICATION_SMTP_URL and a confirmed sender in EMAIL_VERIFICATION_FROM. The user must enter the code mailed to that address in the same session. Without SMTP, those addresses cannot be linked.
4. Run the index plan with the intended MONGODB_URI and `node scripts/audit-email-identities.mjs --database NAME`. It reports aggregate legacy email duplicates, conflicts in the new verified identity fields and the status of three required indexes. After separate approval, run the plan with `--apply --approval CHANGE_ID` using index-only privileges. The script creates only missing indexes, never backfills users and stops on conflicting definitions or verified identity data. Linking requires both partial unique indexes and the challenge TTL. [Reduced release runbook](profile-support-release.md)
5. Consent is recorded through the profile newsletter setting or POST /api/newsletter with {"subscribe":true}. DELETE /api/newsletter unsubscribes. Legacy newsletter flags alone are insufficient. Use the verified-email and explicit-consent criteria in marketingConsentFilter when selecting marketing recipients.

The User stores emailVerifiedAt, emailVerificationProvider, verifiedEmailKey, googleSubject, and newsletterSubscribedAt. A replacement address clears verification and consent. A new verified address requires a fresh opt-in. The emaillinkchallenges collection stores hashed proof tokens and has a TTL index on expiresAt. Google ID tokens are never persisted.

[Google server-side ID token verification guide](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)
