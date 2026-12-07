import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { ApiError, type GqlClient } from '../../api/client.js';
import { addDays, daysBetween } from '../../dates.js';
import { op } from '../../graphql/ops.js';
import { createdDonationIds, fetchAccountBasics, isManual, type DesignationAccount } from '../../tools/donations.js';
import { fetchDonations } from '../../tools/giving.js';
import type { PreviewRow, WriteOp } from '../types.js';

export const DOUBLE_ENTRY_DAYS = 14;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const randomSuffix = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/** `MANUAL-<LastName>-<suffix>`: last name = text before the first comma, else the last word; letters/digits only. */
export function placeholderAccountNumber(contactName: string, suffix: string): string {
  const raw = contactName.includes(',') ? contactName.split(',')[0] : contactName.trim().split(/\s+/).at(-1) ?? '';
  return `MANUAL-${raw.replace(/[^A-Za-z0-9]/g, '') || 'Donor'}-${suffix}`;
}

interface DonorAccount { id: string; accountNumber: string; displayName: string | null }

async function donationTarget(c: GqlClient, accountListId: string, contactId: string) {
  let d: any;
  try {
    d = await c.request(op('DonationTarget'), { accountListId, contactId }, 'DonationTarget');
  } catch (err) {
    if (err instanceof ApiError && /not found|couldn't find/i.test(err.message)) throw new ApiError(`Contact not found: ${contactId}`);
    throw err;
  }
  const donorAccounts: DonorAccount[] = d.contact.contactDonorAccounts.nodes
    .map((n: any) => ({ id: n.donorAccount.id, accountNumber: n.donorAccount.accountNumber, displayName: n.donorAccount.displayName ?? null }))
    .sort((a: DonorAccount, b: DonorAccount) => a.id.localeCompare(b.id));
  return { id: d.contact.id as string, name: d.contact.name as string, donorAccounts };
}

// ---------- add_donation ----------
const addShape = {
  contactId: z.string(),
  amount: z.number().positive(),
  donationDate: date.describe('Gift date (YYYY-MM-DD)'),
  currency: z.string().optional().describe('Defaults to the account list currency'),
  designationAccountId: z.string().optional().describe('Required only if you have several designation accounts'),
  donorAccountId: z.string().optional().describe("Required only if the contact has several donor accounts"),
  organizationId: z.string().optional().describe('Only when a donor account must be created and you have several organizations'),
  appealId: z.string().optional(),
  appealAmount: z.number().optional(),
  paymentMethod: z.string().optional(),
  memo: z.string().optional(),
  motivation: z.string().optional(),
};
const addSchema = z.object({ ...addShape, placeholderSuffix: z.string().regex(/^[A-Z0-9]{4}$/).optional() }).strict();
export type AddDonation = z.infer<typeof addSchema> & { placeholderSuffix: string };

interface NearbyGift { id: string; date: string; amount: number; currency: string; remoteId: string | null }
interface AddSnap {
  contact: { id: string; name: string; donorAccounts: DonorAccount[] };
  currency: string;
  designationAccounts: DesignationAccount[];
  organizations: { id: string; name: string }[];
  nearby: NearbyGift[];
}

const currencyOf = (i: AddDonation, s: AddSnap) => i.currency ?? s.currency;

function resolveDesignation(i: AddDonation, s: AddSnap): DesignationAccount {
  if (i.designationAccountId) {
    const d = s.designationAccounts.find((x) => x.id === i.designationAccountId);
    if (!d) throw new Error(`Designation account ${i.designationAccountId} is not on this account list. Use list_designation_accounts.`);
    return d;
  }
  if (s.designationAccounts.length === 1) return s.designationAccounts[0];
  if (!s.designationAccounts.length) throw new Error('This account list has no designation accounts.');
  throw new Error(`You have ${s.designationAccounts.length} designation accounts; pass designationAccountId (${s.designationAccounts.map((d) => `${d.name} = ${d.id}`).join(', ')}).`);
}

/** The existing donor account to use, or null when one must be created. */
function resolveDonor(i: AddDonation, s: AddSnap): DonorAccount | null {
  const list = s.contact.donorAccounts;
  if (i.donorAccountId) {
    const d = list.find((x) => x.id === i.donorAccountId);
    if (!d) throw new Error(`Donor account ${i.donorAccountId} is not on ${s.contact.name}. Its donor accounts: ${list.map((x) => `${x.accountNumber} = ${x.id}`).join(', ') || 'none'}.`);
    return d;
  }
  if (list.length === 1) return list[0];
  if (list.length > 1) throw new Error(`${s.contact.name} has ${list.length} donor accounts; pass donorAccountId (${list.map((x) => `${x.accountNumber} = ${x.id}`).join(', ')}).`);
  return null;
}

function resolveOrganization(i: AddDonation, s: AddSnap): string {
  if (i.organizationId) return i.organizationId;
  if (s.organizations.length === 1) return s.organizations[0].id;
  throw new Error(
    `${s.contact.name} has no donor account, so one must be created, and you have ${s.organizations.length} organizations; pass organizationId (${s.organizations.map((o) => `${o.name} = ${o.id}`).join(', ')}).`,
  );
}

const NEW_DONOR_NOTE =
  'A placeholder donor account will be created for this contact. If the sync later brings this donor in under their real account number, MPDX may hold two donor accounts for them; find_donation_duplicates and merge_contacts clean that up.';

function addRows(entries: { i: AddDonation; snap: unknown }[]): PreviewRow[][] {
  const newDonorShown = new Set<string>();
  return entries.map(({ i, snap }, idx) => {
    const s = snap as AddSnap;
    const recordId = addDonationOp.recordIds(i)[0];
    const label = s.contact.name;
    const cur = currencyOf(i, s);
    const rows: PreviewRow[] = [];
    const row = (field: string, after: unknown) => rows.push({ recordId, label, field, before: null, after });

    const designation = resolveDesignation(i, s);
    const donor = resolveDonor(i, s);
    if (donor) row('donorAccount', donor.accountNumber);
    else {
      resolveOrganization(i, s);
      if (newDonorShown.has(i.contactId)) row('donorAccount', 'the new donor account above');
      else {
        newDonorShown.add(i.contactId);
        row('donorAccount', `new: ${placeholderAccountNumber(s.contact.name, i.placeholderSuffix)} (created and attached to this contact)`);
        row('note', NEW_DONOR_NOTE);
      }
    }
    row('designation', designation.name);
    row('date', i.donationDate);
    row('amount', `${i.amount} ${cur}`);
    for (const k of ['appealId', 'appealAmount', 'paymentMethod', 'memo', 'motivation'] as const) {
      if (i[k] !== undefined) row(k === 'appealId' ? 'appeal' : k, i[k]);
    }
    for (const g of s.nearby) {
      row('warning', `Possible double entry: a ${g.remoteId ? 'synced' : 'manual'} gift of ${g.amount} ${g.currency} on ${g.date} (id ${g.id}) is already in MPDX.`);
    }
    entries.forEach((o, j) => {
      const os = o.snap as AddSnap;
      if (j === idx || o.i.contactId !== i.contactId || o.i.amount !== i.amount || currencyOf(o.i, os) !== cur) return;
      if (Math.abs(daysBetween(i.donationDate, o.i.donationDate)) > DOUBLE_ENTRY_DAYS) return;
      row('warning', `Possible double entry: this batch also adds ${o.i.amount} ${cur} on ${o.i.donationDate} for this contact.`);
    });
    return rows;
  });
}

export const addDonationOp: WriteOp<AddDonation> = {
  kind: 'add_donation', isMerge: false, shape: addShape,
  description:
    "Add a gift that did not come through the organization sync (hand entry). Defaults: currency = account list currency, the only designation account, the contact's only donor account; if the contact has no donor account, a placeholder MANUAL- donor account is created and attached. The preview flags possible double entries (same amount within 14 days, already in MPDX or elsewhere in the batch). Several gifts go through preview_batch for one approval. For a brand-new partner, create_contact first (its own approval), then add the gift.",
  parse(input) {
    const i = addSchema.parse(input);
    return { ...i, ...(i.currency ? { currency: i.currency.toUpperCase() } : {}), placeholderSuffix: i.placeholderSuffix ?? randomSuffix() };
  },
  recordIds: (i) => [`${i.contactId}:${i.donationDate}:${i.amount}`],
  async snapshot(c, accountListId, i): Promise<AddSnap> {
    const contact = await donationTarget(c, accountListId, i.contactId);
    const basics = await fetchAccountBasics(c, accountListId);
    const currency = i.currency ?? basics.currency;
    let nearby: NearbyGift[] = [];
    if (contact.donorAccounts.length) {
      const { donations } = await fetchDonations(c, {
        accountListId,
        from: addDays(i.donationDate, -DOUBLE_ENTRY_DAYS), to: addDays(i.donationDate, DOUBLE_ENTRY_DAYS),
        donorAccountIds: contact.donorAccounts.map((d) => d.id),
      });
      nearby = donations
        .filter((d) => d.amount === i.amount && d.currency === currency)
        .map((d) => ({ id: d.id, date: d.date, amount: d.amount, currency: d.currency, remoteId: d.remoteId }))
        .sort((a, b) => a.id.localeCompare(b.id));
    }
    return {
      contact, currency: basics.currency,
      designationAccounts: [...basics.designationAccounts].sort((a, b) => a.id.localeCompare(b.id)),
      organizations: [...basics.organizations].sort((a, b) => a.id.localeCompare(b.id)),
      nearby,
    };
  },
  preview: (i, snap) => addRows([{ i, snap }])[0],
  previewAll: addRows,
  async apply(c, accountListId, i, snap) {
    const s = snap as AddSnap;
    const designation = resolveDesignation(i, s);
    let donor = resolveDonor(i, s);
    let created: { accountNumber: string } | undefined;
    if (!donor) {
      // None at preview time. Another gift in this batch may have created one since; reuse it.
      const now = await donationTarget(c, accountListId, i.contactId);
      if (now.donorAccounts.length === 1) donor = now.donorAccounts[0];
      else if (now.donorAccounts.length > 1) throw new Error(`${s.contact.name} now has ${now.donorAccounts.length} donor accounts; make a fresh preview and pick one.`);
      else {
        const accountNumber = placeholderAccountNumber(s.contact.name, i.placeholderSuffix);
        await c.request(op('AttachDonorAccount'), {
          accountListId,
          attributes: { id: i.contactId, donorAccount: { accountNumber, name: s.contact.name, organizationId: resolveOrganization(i, s) } },
        }, 'AttachDonorAccount');
        const after = await donationTarget(c, accountListId, i.contactId);
        donor = after.donorAccounts.find((d) => d.accountNumber === accountNumber) ?? null;
        if (!donor) throw new Error(`MPDX did not show the new donor account ${accountNumber} on ${s.contact.name}; the gift was not added.`);
        created = { accountNumber };
      }
    }
    const attributes: Record<string, unknown> = {
      amount: i.amount, currency: currencyOf(i, s), donationDate: i.donationDate,
      designationAccountId: designation.id, donorAccountId: donor.id,
    };
    for (const k of ['appealId', 'appealAmount', 'paymentMethod', 'memo', 'motivation'] as const) if (i[k] !== undefined) attributes[k] = i[k];
    try {
      const d = await c.request(op('CreateDonationRecord'), { accountListId, attributes }, 'CreateDonationRecord');
      return { donation: d.createDonation.donation, ...(created ? { donorAccountCreated: created } : {}) };
    } catch (err) {
      if (!created) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Donor account ${created.accountNumber} was created and attached to ${s.contact.name}, but the gift was not added: ${msg}`);
    }
  },
};

// ---------- existing gifts ----------
export interface GiftSnap {
  id: string; date: string; amount: number; currency: string;
  designationAccountId: string | null; designationName: string | null;
  donorAccountId: string | null; donorAccountNumber: string | null; contactName: string | null;
  appealId: string | null; appealName: string | null; appealAmount: number | null;
  paymentMethod: string | null; memo: string | null; motivation: string | null;
  remoteId: string | null; manual: boolean;
}

export async function donationSnapshot(c: GqlClient, accountListId: string, id: string): Promise<GiftSnap> {
  let d: any;
  try {
    d = await c.request(op('DonationById'), { accountListId, id }, 'DonationById');
  } catch (err) {
    if (/not found|couldn't find/i.test(err instanceof Error ? err.message : '')) throw new ApiError(`Gift not found: ${id}`);
    throw err;
  }
  const g = d.donation;
  const remoteId = g.remoteId || null;
  return {
    id: g.id, date: g.donationDate, amount: g.amount.amount, currency: g.amount.currency,
    designationAccountId: g.designationAccount?.id ?? null, designationName: g.designationAccount?.name ?? null,
    donorAccountId: g.donorAccount?.id ?? null, donorAccountNumber: g.donorAccount?.accountNumber ?? null,
    contactName: g.donorAccount?.contacts?.nodes?.[0]?.name ?? g.donorAccount?.displayName ?? null,
    appealId: g.appeal?.id ?? null, appealName: g.appeal?.name ?? null, appealAmount: g.appealAmount?.amount ?? null,
    paymentMethod: g.paymentMethod ?? null, memo: g.memo ?? null, motivation: g.motivation ?? null,
    remoteId, manual: isManual({ id: g.id, remoteId }, createdDonationIds()),
  };
}

const giftLabel = (s: GiftSnap) => `${s.contactName ?? 'Unknown donor'}, ${s.date}`;
const SYNCED_EDITABLE = ['appealId', 'appealAmount', 'memo', 'motivation'];
const SNAP_KEY: Record<string, keyof GiftSnap> = { donationDate: 'date' };
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const updateChanges = z.object({
  amount: z.number().positive().optional(),
  currency: z.string().optional(),
  donationDate: date.optional(),
  designationAccountId: z.string().optional(),
  donorAccountId: z.string().optional(),
  appealId: z.string().nullable().optional(),
  appealAmount: z.number().nullable().optional(),
  paymentMethod: z.string().nullable().optional(),
  memo: z.string().nullable().optional(),
  motivation: z.string().nullable().optional(),
}).strict();
const updateShape = { donationId: z.string(), changes: updateChanges };
type UpdateDonation = { donationId: string; changes: z.infer<typeof updateChanges> };

function giftDiff(i: UpdateDonation, s: GiftSnap) {
  return Object.entries(i.changes)
    .filter(([k, v]) => v !== undefined && !same(s[SNAP_KEY[k] ?? (k as keyof GiftSnap)], v))
    .map(([k, v]) => ({ field: k, before: s[SNAP_KEY[k] ?? (k as keyof GiftSnap)] ?? null, after: v }));
}

export const updateDonationOp: WriteOp<UpdateDonation> = {
  kind: 'update_donation', isMerge: false, shape: updateShape,
  description:
    'Edit a gift. Hand-entered gifts: any field. Gifts that came through the organization sync: only appealId, appealAmount, memo and motivation (other changes would be overwritten or put MPDX out of step with the organization).',
  parse(input) {
    const i = z.object(updateShape).strict().parse(input);
    return i.changes.currency ? { ...i, changes: { ...i.changes, currency: i.changes.currency.toUpperCase() } } : i;
  },
  recordIds: (i) => [i.donationId],
  snapshot: (c, a, i) => donationSnapshot(c, a, i.donationId),
  preview(i, snap) {
    const s = snap as GiftSnap;
    const diff = giftDiff(i, s);
    if (!diff.length) throw new Error('Nothing to change: every requested value already matches MPDX.');
    const blocked = s.manual ? [] : diff.filter((d) => !SYNCED_EDITABLE.includes(d.field)).map((d) => d.field);
    if (blocked.length) {
      throw new Error(`This gift came through the sync; only appeal, appeal amount, memo and motivation can be changed (other changes would be overwritten or put MPDX out of step with the organization's records). Refused: ${blocked.join(', ')}.`);
    }
    return diff.map((d) => ({ recordId: i.donationId, label: giftLabel(s), ...d }));
  },
  async apply(c, accountListId, i, snap) {
    const attributes: Record<string, unknown> = { id: i.donationId };
    for (const d of giftDiff(i, snap as GiftSnap)) attributes[d.field] = d.after;
    return c.request(op('UpdateDonationRecord'), { accountListId, attributes }, 'UpdateDonationRecord');
  },
};

const deleteShape = { donationId: z.string() };
export const deleteDonationOp: WriteOp<{ donationId: string }> = {
  kind: 'delete_donation', isMerge: false, shape: deleteShape,
  description:
    'Delete a hand-entered gift (e.g. the manual copy of a gift that later came through the sync; see find_donation_duplicates). Gifts that came through the sync cannot be deleted. The change log keeps the full gift so it can be re-entered.',
  parse: (input) => z.object(deleteShape).strict().parse(input),
  recordIds: (i) => [i.donationId],
  snapshot: (c, a, i) => donationSnapshot(c, a, i.donationId),
  preview(i, snap) {
    const s = snap as GiftSnap;
    if (!s.manual) {
      throw new Error('This gift came through the sync and cannot be deleted here; it would come back or put MPDX out of step. Edit its appeal/memo instead, or ask the organization to correct it.');
    }
    const fields: [string, unknown][] = [
      ['date', s.date], ['amount', `${s.amount} ${s.currency}`], ['designation', s.designationName], ['donorAccount', s.donorAccountNumber],
      ['appeal', s.appealName], ['appealAmount', s.appealAmount], ['paymentMethod', s.paymentMethod], ['memo', s.memo], ['motivation', s.motivation],
    ];
    return fields
      .filter(([, v], n) => n < 4 || v != null)
      .map(([field, before]) => ({ recordId: i.donationId, label: giftLabel(s), field, before, after: '(deleted)' }));
  },
  apply: (c, accountListId, i) => c.request(op('DeleteDonationRecord'), { accountListId, id: i.donationId }, 'DeleteDonationRecord'),
};

export const donationOps: WriteOp<any>[] = [addDonationOp, updateDonationOp, deleteDonationOp];
