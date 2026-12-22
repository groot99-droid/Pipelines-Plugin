// Sending mail. One interface, two makes: a memory mailer for tests, and one that posts to a mail service's
// web API over HTTPS (outgoing SMTP is closed on the hosting plan). Nothing here writes a message, an address
// or a link to a log.

// Keeps what it was asked to send. For tests.
export function createMemoryMailer() {
  const sent = [];
  return {sent, async send(message) { sent.push({...message}); }};
}

// Posts {from, to, subject, text} as JSON with the key as a Bearer token. That is the shape several mail
// services take (Resend is one); another service needs its own few lines here.
export function createHttpMailer({apiUrl, apiKey, from, fetch = globalThis.fetch, timeoutMs = 8000}) {
  if (!apiUrl || !apiKey || !from) throw new Error("mail needs MAIL_API_URL, MAIL_API_KEY and MAIL_FROM");
  if (new URL(apiUrl).protocol !== "https:") throw new Error("MAIL_API_URL must be an https address");
  return {
    async send({to, subject, text}) {
      const res = await fetch(apiUrl, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
        headers: {"content-type": "application/json", authorization: `Bearer ${apiKey}`},
        body: JSON.stringify({from, to, subject, text}),
      });
      await res.body?.cancel?.();
      if (!res.ok) throw new Error(`the mail service answered ${res.status}`);
    },
  };
}
