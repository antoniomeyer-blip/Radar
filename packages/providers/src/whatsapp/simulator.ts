import { randomUUID } from "node:crypto";
import type { NumberStatus, SendResult, WhatsAppProvider } from "./types";

/**
 * Canal de teste ("Modo Teste"): não fala com nenhum servidor. Cada envio vira só um
 * registro no histórico do Radar, e quem testa responde como lead pela tela /teste.
 * Serve para validar IA, aprovação, cadência e Inbox sem chip nem servidor de WhatsApp.
 */
export class SimulatorProvider implements WhatsAppProvider {
  readonly name = "simulator" as const;

  async sendPresence(): Promise<void> {}

  async sendText(): Promise<SendResult> {
    return { providerMessageId: `sim-${randomUUID()}` };
  }

  async sendImage(): Promise<SendResult> {
    return { providerMessageId: `sim-${randomUUID()}` };
  }

  async sendAudio(): Promise<SendResult> {
    return { providerMessageId: `sim-${randomUUID()}` };
  }

  async checkNumberStatus(numbers: string[]): Promise<NumberStatus[]> {
    return numbers.map((number) => ({ number, exists: true }));
  }

  async connectionState() {
    return "open" as const;
  }
}
