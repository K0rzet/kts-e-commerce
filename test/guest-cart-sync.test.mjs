import test from 'node:test';
import assert from 'node:assert/strict';
import { syncGuestCart } from '../src/store/guestCartSync.ts';

function setup() {
  const values = new Map([
    ['cart', JSON.stringify([{ id: 7, product: { id: 7 }, quantity: 2, selected: true }])]
  ]);
  let current = () => true;
  let quantity = 3;
  let reads = 0;
  let writes = 0;
  let rejectGet = false;
  let rejectSet = null;
  const sync = (accountId = 'example-account') => syncGuestCart({
    storage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key)
    },
    accountId,
    isCurrentAccount: () => current(),
    getAccountCart: async () => {
      reads++;
      if (rejectGet) throw new Error('offline');
      return [{ id: 199, product: { id: 7 }, quantity }];
    },
    setAccountCartLines: async lines => {
      writes++;
      assert.equal(lines.length, 1);
      assert.equal(lines[0].productId, 7);
      if (rejectSet === 'before') throw new Error('not delivered');
      quantity = lines[0].quantity;
      if (rejectSet === 'after') throw new Error('response lost');
    }
  });
  return {
    sync,
    values,
    setRejectGet: value => { rejectGet = value; },
    setRejectSet: value => { rejectSet = value; },
    setQuantity: value => { quantity = value; },
    setCurrent: value => { current = value; },
    state: () => ({ quantity, reads, writes })
  };
}

test('retains the original cart if sign-in succeeds but the first cart read is offline', async () => {
  const f = setup();
  const original = f.values.get('cart');
  f.setRejectGet(true);
  await assert.rejects(f.sync(), /offline/);
  assert.equal(f.values.get('cart'), original);
  assert.equal(f.state().writes, 0);
  f.setRejectGet(false);
  await f.sync();
  assert.equal(f.state().quantity, 5);
  assert.equal(f.values.has('cart'), false);
});

test('retry after a lost response does not double-add quantities', async () => {
  const f = setup();
  f.setRejectSet('after');
  await assert.rejects(f.sync(), /response lost/);
  assert.equal(f.state().quantity, 5);
  assert.equal(f.values.has('cart'), true);
  await f.sync();
  assert.deepEqual(f.state(), { quantity: 5, reads: 2, writes: 1 });
  assert.equal(f.values.has('cart'), false);
  assert.equal(f.values.has('cart:sync-attempt'), false);
});

test('shares neither cart state nor pending operation across different accounts', async () => {
  const f = setup();
  f.setRejectSet('before');
  await assert.rejects(f.sync(), /not delivered/);
  await assert.rejects(f.sync('another-account'), /earlier cart transfer/);
  assert.equal(f.state().writes, 1);
  assert.equal(f.values.has('cart'), true);
});

test('retry preserves a concurrent edit that matches neither baseline nor target', async () => {
  const f = setup();
  f.setRejectSet('before');
  await assert.rejects(f.sync(), /not delivered/);
  f.setQuantity(4);
  await assert.rejects(f.sync(), /account cart changed/);
  assert.deepEqual(f.state(), { quantity: 4, reads: 2, writes: 1 });
  assert.equal(f.values.has('cart'), true);
});

test('a session change during transfer leaves the guest cart in storage', async () => {
  const f = setup();
  let checks = 0;
  f.setCurrent(() => ++checks === 1);
  await assert.rejects(f.sync(), /account or guest cart changed/);
  assert.equal(f.state().writes, 0);
  assert.equal(f.values.has('cart'), true);
});
