import { publicOrigin } from "../config";
import { buildWatcherEmailHtml } from "../mail/templates";
import { sendNotificationEmail } from "../mail/resend";

export { buildWatcherEmailHtml };

export async function sendWatcherEmail(input: {
  subject: string;
  title: string;
  body: string;
  resourceUrl?: string;
  observed?: string;
}) {
  const html = buildWatcherEmailHtml({
    ...input,
    consoleUrl: publicOrigin(),
  });

  return sendNotificationEmail({
    subject: input.subject,
    html,
    text: `${input.title}\n\n${input.body}${input.resourceUrl ? `\n\n${input.resourceUrl}` : ""}`,
  });
}
