/** The one file that talks to Amazon SES, kept apart so everything else can be tested without it. */
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';

let client: SESv2Client | null = null;

export async function sendWithSes(m: { from: string; to: string; subject: string; text: string }): Promise<void> {
  client ??= new SESv2Client({ region: process.env.AWS_REGION });
  await client.send(new SendEmailCommand({
    FromEmailAddress: m.from,
    Destination: { ToAddresses: [m.to] },
    Content: { Simple: {
      Subject: { Data: m.subject, Charset: 'UTF-8' },
      Body:    { Text: { Data: m.text, Charset: 'UTF-8' } },
    } },
  }));
}
