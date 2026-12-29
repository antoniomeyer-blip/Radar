import { CloudApiProvider } from "./cloud-api";
import { EvolutionProvider } from "./evolution";
import { SimulatorProvider } from "./simulator";
import { WahaProvider } from "./waha";
import type { CloudApiCredentials, EvolutionCredentials, WahaCredentials, WhatsAppProvider } from "./types";

export * from "./types";
export { CloudApiProvider, EvolutionProvider, SimulatorProvider, WahaProvider };

export type WhatsAppCredentials =
  | ({ provider: "evolution" } & EvolutionCredentials)
  | ({ provider: "waha" } & WahaCredentials)
  | ({ provider: "cloud_api" } & CloudApiCredentials)
  | { provider: "simulator" };

export function createWhatsAppProvider(creds: WhatsAppCredentials): WhatsAppProvider {
  switch (creds.provider) {
    case "evolution":
      return new EvolutionProvider(creds);
    case "waha":
      return new WahaProvider(creds);
    case "cloud_api":
      return new CloudApiProvider(creds);
    case "simulator":
      return new SimulatorProvider();
  }
}
