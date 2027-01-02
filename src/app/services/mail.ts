/**
 * Outgoing mail (email receipts). On Cloudron the sendmail addon provides the
 * CLOUDRON_MAIL_* settings; elsewhere SMTP_URL can point at any SMTP server.
 * Without either, BOSS says email isn't set up rather than failing a sale.
 */
import nodemailer from "nodemailer";

export interface Mailer {
  configured(): boolean;
  send(msg: { to: string; subject: string; text: string; html: string }): Promise<void>;
}

export function liveMailer(): Mailer {
  const env = process.env;
  const transport = env.CLOUDRON_MAIL_SMTP_SERVER
    ? nodemailer.createTransport({
        host: env.CLOUDRON_MAIL_SMTP_SERVER,
        port: Number(env.CLOUDRON_MAIL_SMTP_PORT || 2525),
        secure: false,
        auth: env.CLOUDRON_MAIL_SMTP_USERNAME ? { user: env.CLOUDRON_MAIL_SMTP_USERNAME, pass: env.CLOUDRON_MAIL_SMTP_PASSWORD } : undefined,
        tls: { rejectUnauthorized: false }, // Cloudron's internal mail relay uses its own certificate
      })
    : env.SMTP_URL
      ? nodemailer.createTransport(env.SMTP_URL)
      : null;
  const from = env.CLOUDRON_MAIL_FROM || env.MAIL_FROM || "boss@localhost";
  const fromName = env.CLOUDRON_MAIL_FROM_DISPLAY_NAME || "Jason's Books & Coffee";
  return {
    configured: () => !!transport,
    async send(m) {
      if (!transport) throw new Error("Email isn't set up on this server.");
      await transport.sendMail({ from: { name: fromName, address: from }, to: m.to, subject: m.subject, text: m.text, html: m.html });
    },
  };
}

/** Collects messages instead of sending them (tests). */
export class FakeMailer implements Mailer {
  sent: { to: string; subject: string; text: string; html: string }[] = [];
  configured() {
    return true;
  }
  async send(m: { to: string; subject: string; text: string; html: string }) {
    this.sent.push(m);
  }
}
