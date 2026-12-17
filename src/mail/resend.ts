import { config } from "../config";

export async function sendNotificationEmail(input: {
  subject: string;
  html: string;
  text: string;
}): Promise<{ ok: true; id?: string } | { ok: false; error: string }> {
  const apiKey = config.resendApiKey.trim();
  if (!apiKey) return { ok: false, error: "RESEND API key is not configured on the cloud server." };

  const to = config.notifyEmail.trim();
  const from = config.resendFrom.trim() || "Aira <aira@kreyon.in>";

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: input.subject,
        html: input.html,
        text: input.text,
      }),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      return { ok: false, error: `Resend ${response.status}: ${text.slice(0, 200)}` };
    }
    const json = (await response.json().catch(() => ({}))) as { id?: string };
    return { ok: true, id: json.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
