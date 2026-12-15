import nodemailer, { type Transporter } from 'nodemailer';
import { getConfig } from '../config.js';

let transport: Transporter | undefined;

function getTransport(): Transporter {
  if (!transport) {
    const { host, port } = getConfig().smtp;
    transport = nodemailer.createTransport({ host, port, secure: false, pool: true, maxConnections: 3 });
  }
  return transport;
}

export interface MailMessage {
  to: Array<{ email: string; name: string }>;
  subject: string;
  text: string;
}

export async function sendMail(message: MailMessage): Promise<void> {
  await getTransport().sendMail({
    from: getConfig().smtp.from,
    to: message.to.map((t) => ({ address: t.email, name: t.name })),
    subject: message.subject,
    text: message.text,
  });
}

export function closeMailer(): void {
  transport?.close();
  transport = undefined;
}
