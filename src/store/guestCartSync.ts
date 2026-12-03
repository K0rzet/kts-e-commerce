type Line = { productId: number; quantity: number; selected: boolean };
type PlannedLine = Line & { previousQuantity: number };
type Attempt = { accountId: string; snapshot: string; lines: PlannedLine[] };
const CART_KEY = 'cart';
const ATTEMPT_KEY = 'cart:sync-attempt';

type Options = {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  accountId: string;
  isCurrentAccount: () => boolean;
  getAccountCart: () => Promise<Array<{ product: { id: number }; quantity: number }>>;
  setAccountCartLines: (lines: Line[]) => Promise<unknown>;
};

export async function syncGuestCart({
  storage, accountId, isCurrentAccount, getAccountCart, setAccountCartLines
}: Options): Promise<boolean> {
  const snapshot = storage.getItem(CART_KEY);
  if (!snapshot) return false;
  const guest = JSON.parse(snapshot) as Array<{ product: { id: number }; quantity: number; selected: boolean }>;
  if (!Array.isArray(guest) || !guest.length) return false;
  if (guest.some(line => !Number.isSafeInteger(line?.product?.id) ||
    !Number.isSafeInteger(line?.quantity) || line.quantity < 1)) {
    throw new Error('The saved guest cart could not be read.');
  }

  function assertUnchanged() {
    if (!isCurrentAccount() || storage.getItem(CART_KEY) !== snapshot) {
      throw new Error('The account or guest cart changed during transfer.');
    }
  }

  assertUnchanged();
  const saved = storage.getItem(ATTEMPT_KEY);
  const attempt = saved ? JSON.parse(saved) as Attempt : null;
  if (attempt && (attempt.accountId !== accountId || attempt.snapshot !== snapshot)) {
    throw new Error('An earlier cart transfer needs review before retrying.');
  }
  const serverCart = await getAccountCart();
  assertUnchanged();
  const quantities = new Map(serverCart.map(item => [item.product.id, item.quantity]));
  const lines = attempt?.lines ?? guest.map(item => {
    const previousQuantity = quantities.get(item.product.id) ?? 0;
    return {
      productId: item.product.id,
      quantity: previousQuantity + item.quantity,
      selected: item.selected,
      previousQuantity
    };
  });

  // The endpoint upserts absolute quantities. On retry, do not add twice.
  const remaining = lines.filter(line => {
    const current = quantities.get(line.productId) ?? 0;
    if (current === line.quantity) return false;
    if (current === line.previousQuantity) return true;
    throw new Error('The account cart changed; review it before retrying.');
  });
  if (remaining.length) {
    // Save before sending, so even a response lost after server write is recoverable.
    if (!attempt) storage.setItem(ATTEMPT_KEY, JSON.stringify({ accountId, snapshot, lines }));
    await setAccountCartLines(remaining.map(({ productId, quantity, selected }) =>
      ({ productId, quantity, selected })));
  }

  assertUnchanged();
  storage.removeItem(CART_KEY);
  storage.removeItem(ATTEMPT_KEY);
  return true;
}
