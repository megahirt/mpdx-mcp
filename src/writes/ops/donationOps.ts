import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { ApiError, type GqlClient } from '../../api/client.js';
import { addDays, daysBetween } from '../../dates.js';
import { op } from '../../graphql/ops.js';
import { fetchAccountBasics, type DesignationAccount } from '../../tools/donations.js';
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
    return { ...i, placeholderSuffix: i.placeholderSuffix ?? randomSuffix() };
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

export const donationOps: WriteOp<any>[] = [addDonationOp];
