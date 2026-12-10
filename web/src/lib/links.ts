// What a money link needs on the device: the secret that rides in the address after the #, a place
// to remember the links this browser made, and a guess at where the person opening one lives.
import type { Hex } from "viem";

const KEY = "cruce.links";

export interface SentLink {
  id: string;
  secret: string;
  token: string;
  amount: string;
  name: string | null;
  at: number;
}

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export const newSecret = () => b64url(crypto.getRandomValues(new Uint8Array(16)));
export const random32 = () => `0x${hex(crypto.getRandomValues(new Uint8Array(32)))}` as Hex;

export async function hashSecret(secret: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))));
}

export const linkUrl = (id: string, secret: string) => `${location.origin}/l/${id}#${secret}`;
export const serial = (mark: string) => `${mark.slice(0, 4)} ${mark.slice(4, 8)}`.toUpperCase();

export function sentLinks(): SentLink[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]") as SentLink[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function rememberLink(l: SentLink): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([l, ...sentLinks().filter((x) => x.id !== l.id)].slice(0, 30)));
  } catch {
    // storage blocked: the link still works, it just isn't listed here later
  }
}

const ZONES: [RegExp, string][] = [
  [/^Africa\/Lagos$/, "NG"],
  [/^Africa\/Nairobi$/, "KE"],
  [/^Africa\/Accra$/, "GH"],
  [/^America\/(Argentina\/|Buenos_Aires|Cordoba|Mendoza|Rosario|Jujuy|Catamarca)/, "AR"],
  [/^America\/(Sao_Paulo|Bahia$|Fortaleza|Recife|Manaus|Belem|Cuiaba|Campo_Grande|Porto_Velho|Boa_Vista|Rio_Branco|Maceio|Araguaina|Noronha|Santarem|Eirunepe)/, "BR"],
  [/^America\/(Mexico_City|Monterrey|Tijuana|Cancun|Merida|Chihuahua|Hermosillo|Mazatlan|Matamoros|Ojinaga|Bahia_Banderas|Ciudad_Juarez)/, "MX"],
  [/^America\/Bogota$/, "CO"],
];

/** The clock's zone says more about where a phone is than its language does. Null when it says nothing we cover. */
export function guessCountry(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    for (const [re, code] of ZONES) if (re.test(zone)) return code;
    const region = /-([A-Z]{2})$/.exec(navigator.language)?.[1];
    return region && ["NG", "KE", "GH", "AR", "BR", "MX", "CO"].includes(region) ? region : null;
  } catch {
    return null;
  }
}

export const LOCAL_OF: Record<string, string> = { NG: "cNGN", AR: "wARS", BR: "wBRL", CO: "wCOP" };
export const SLUG_OF: Record<string, string> = { NG: "nigeria", KE: "kenya", GH: "ghana", AR: "argentina", BR: "brazil", MX: "mexico", CO: "colombia" };
