import { randomUUID } from "node:crypto";
import type { OutgoingEmail } from "./types";

function encodeHeader(v: string): string {
  // eslint-disable-next-line no-control-regex
  return /^[\x00-\x7F]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`;
}

function encodeAddress(addr: string): string {
  const m = /^(.*)<([^>]+)>\s*$/.exec(addr);
  if (!m) return addr.trim();
  const name = m[1]!.trim().replace(/^"|"$/g, "");
  return name ? `${encodeHeader(name)} <${m[2]!.trim()}>` : `<${m[2]!.trim()}>`;
}

export function domainOf(addr: string): string {
  const email = /<([^>]+)>/.exec(addr)?.[1] ?? addr;
  return email.split("@")[1]?.trim() ?? "localhost";
}

export function newMessageId(from: string): string {
  return `<${randomUUID()}@${domainOf(from)}>`;
}

function b64lines(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
}

/** Monta uma mensagem RFC 5322 multipart/alternative (texto + HTML). */
export function buildMime(msg: OutgoingEmail, messageId = newMessageId(msg.from)): string {
  const boundary = `radar-${randomUUID()}`;
  const text = msg.text ?? htmlToText(msg.html);
  const headers: Record<string, string> = {
    From: encodeAddress(msg.from),
    To: encodeAddress(msg.to),
    Subject: encodeHeader(msg.subject),
    "Message-ID": messageId,
    Date: new Date().toUTCString(),
    "MIME-Version": "1.0",
    "Content-Type": `multipart/alternative; boundary="${boundary}"`,
    ...(msg.inReplyTo ? { "In-Reply-To": msg.inReplyTo } : {}),
    ...(msg.inReplyTo || msg.references?.length
      ? { References: [...(msg.references ?? []), ...(msg.inReplyTo ? [msg.inReplyTo] : [])].join(" ") }
      : {}),
    ...msg.headers,
  };
  return [
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64lines(text),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64lines(msg.html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(br|\/p|\/div|\/li)\s*\/?>/gi, "\n")
    .replace(/<img[^>]*>/gi, "")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, "$2 ($1)")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
