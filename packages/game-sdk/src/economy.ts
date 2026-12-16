import { isJsonValue, type JsonValue, type PlaytestEconomySnapshot } from "@jumby/protocol";
import { JumbyError } from "./error";
import type { createSave } from "./save";

export interface EconomyState {
  currencies: Record<string, number>;
  items: Record<string, number>;
  upgrades: Record<string, number>;
  [key: string]: JsonValue;
}

export interface PurchaseItemOptions {
  itemId: string;
  currency: string;
  price: number;
  quantity?: number;
}

const key = "_jumby_economy";
const initial = (): EconomyState => ({ currencies: {}, items: {}, upgrades: {} });

function validAmount(amount: unknown): amount is number {
  return typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0;
}

function counts(value: JsonValue | undefined): value is Record<string, number> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.values(value).every(validAmount);
}

function state(value: JsonValue | undefined): EconomyState {
  if (value === undefined) return initial();
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
    !counts(value.currencies) || !counts(value.items) || !counts(value.upgrades)) {
    throw new JumbyError("INVALID_ECONOMY_STATE", "The saved economy state is invalid.");
  }
  return { ...value, currencies: value.currencies, items: value.items, upgrades: value.upgrades };
}

function validateId(id: string) {
  if (typeof id !== "string" || !id.trim()) throw new JumbyError("INVALID_ECONOMY_ID", "An economy identifier is required.");
}

function count(values: Record<string, number>, id: string): number {
  return Object.prototype.hasOwnProperty.call(values, id) ? values[id] : 0;
}

function amount(value: number): number {
  if (!validAmount(value)) throw new JumbyError("INVALID_ECONOMY_AMOUNT", "Economy counts must be nonnegative safe integers.");
  return value;
}

export function createEconomy(
  save: ReturnType<typeof createSave>,
  track: (name: string, data: Record<string, JsonValue>) => Promise<void>,
  onStateChange?: () => void,
) {
  let touched = false;
  const markTouched = () => {
    const first = !touched;
    touched = true;
    return first;
  };
  const notify = () => {
    onStateChange?.();
  };

  const api = {
    async getState(): Promise<EconomyState> {
      const result = state(await save.api.get(key));
      if (markTouched()) notify();
      return result;
    },
    async setState(value: EconomyState): Promise<void> {
      if (!isJsonValue(value)) throw new JumbyError("INVALID_ECONOMY_STATE", "The economy state must be JSON-compatible.");
      await save.api.set(key, state(value));
      touched = true;
      notify();
    },
    async changeCurrency(currency: string, delta: number): Promise<number> {
      validateId(currency);
      if (!Number.isSafeInteger(delta)) throw new JumbyError("INVALID_ECONOMY_AMOUNT", "Currency changes must be safe integers.");
      const balance = await save.update(key, (raw) => {
        const value = state(raw);
        const result = amount(count(value.currencies, currency) + delta);
        return { value: { ...value, currencies: { ...value.currencies, [currency]: result } }, result };
      });
      touched = true;
      void track("currency_change", { currency, delta, balance }).catch(() => {});
      notify();
      return balance;
    },
    async purchaseItem({ itemId, currency, price, quantity = 1 }: PurchaseItemOptions): Promise<boolean> {
      validateId(itemId);
      validateId(currency);
      if (!validAmount(price) || !validAmount(quantity) || quantity === 0) {
        throw new JumbyError("INVALID_ECONOMY_AMOUNT", "Price must be nonnegative and quantity must be positive.");
      }
      const cost = amount(price * quantity);
      const purchase = await save.update(key, (raw) => {
        const value = state(raw);
        const balance = count(value.currencies, currency);
        if (balance < cost) return { result: null };
        const remaining = balance - cost;
        return {
          value: {
            ...value,
            currencies: { ...value.currencies, [currency]: remaining },
            items: { ...value.items, [itemId]: amount(count(value.items, itemId) + quantity) },
          },
          result: { balance: remaining },
        };
      });
      touched = true;
      if (!purchase) return false;
      void track("currency_change", { currency, delta: -cost, balance: purchase.balance }).catch(() => {});
      void track("item_purchased", { itemId, currency, price, quantity }).catch(() => {});
      notify();
      return true;
    },
  };

  const playtest = {
    isActive(): boolean {
      return touched;
    },
    async snapshot(): Promise<PlaytestEconomySnapshot> {
      const value = state(await save.api.get(key));
      return {
        currencies: { ...value.currencies },
        items: { ...value.items },
        upgrades: { ...value.upgrades },
      };
    },
    async grantCurrency(currency: string, grant: number): Promise<number> {
      validateId(currency);
      if (!validAmount(grant) || grant === 0) {
        throw new JumbyError("INVALID_ECONOMY_AMOUNT", "Playtest currency grants must be positive safe integers.");
      }
      const balance = await save.update(key, (raw) => {
        const value = state(raw);
        const result = amount(count(value.currencies, currency) + grant);
        return { value: { ...value, currencies: { ...value.currencies, [currency]: result } }, result };
      });
      touched = true;
      return balance;
    },
  };

  return { api, playtest };
}
