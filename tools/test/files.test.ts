import { beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { config, setConfigForTests } from '../config.ts'
import { expenseReport, logExpense, storeDelete, storeFor, storeList, storeMove, storeSave, type Store } from '../files.ts'
import { permissionsFor } from '../policy.ts'
import { availableTo, loadSkills } from '../skills/index.ts'

let root: string
let s: Store
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hal-files-'))
  mkdirSync(join(root, 'chat', 'downloads'), { recursive: true })
  mkdirSync(join(root, 'elsewhere'))
  writeFileSync(join(root, 'chat', 'downloads', 'receipt.pdf'), 'PDFDATA')
  writeFileSync(join(root, 'elsewhere', 'secret.txt'), 'x')
  s = storeFor(join(root, 'chat'), 'America/New_York')
})
const src = () => join(root, 'chat', 'downloads', 'receipt.pdf')

describe('file store', () => {
  test('lives in the chat folder and starts empty', () => {
    expect(s.root).toBe(join(root, 'chat', 'files'))
    expect(storeList(s, {})).toMatch(/empty/)
    expect(() => storeFor(undefined, 'UTC')).toThrow(/no chat folder/)
  })

  test('saves a file, names it, and keeps one copy', () => {
    expect(storeSave(s, { source: src(), folder: 'receipts/2026', name: '2026-12-05 Grocer' })).toMatch(/Saved .*receipts\/2026\/2026-12-05 Grocer\.pdf/)
    expect(storeSave(s, { source: src(), folder: 'receipts/2026' })).toMatch(/Already saved/)
    expect(readdirSync(join(s.root, 'receipts', '2026'))).toEqual(['2026-12-05 Grocer.pdf'])
    expect(storeList(s, {})).toMatch(/receipts\/\n {2}2026\/\n {4}2026-12-05 Grocer\.pdf {2}\(7 B, \d{4}-\d\d-\d\d\)/)
  })

  test('a different file with the same name gets a numbered name', () => {
    storeSave(s, { source: src(), folder: 'x' })
    writeFileSync(src(), 'OTHER')
    expect(storeSave(s, { source: src(), folder: 'x' })).toMatch(/receipt \(2\)\.pdf/)
  })

  test('only takes files from this chat folder', () => {
    expect(() => storeSave(s, { source: join(root, 'elsewhere', 'secret.txt'), folder: 'x' })).toThrow(/outside/)
    symlinkSync(join(root, 'elsewhere'), join(root, 'chat', 'link'))
    expect(() => storeSave(s, { source: join(root, 'chat', 'link', 'secret.txt'), folder: 'x' })).toThrow(/outside/)
    expect(() => storeSave(s, { source: 'downloads/receipt.pdf', folder: 'x' })).toThrow(/full path/)
    storeSave(s, { source: src(), folder: 'x' })
    expect(() => storeSave(s, { source: join(s.root, 'x', 'receipt.pdf'), folder: 'y' })).toThrow(/already in the store/)
  })

  test('refuses paths that leave the store or are hidden', () => {
    for (const folder of ['../x', '/etc', '~/x', 'a/../../b', '.trash', 'a/.hidden', 'a\\b']) {
      expect(() => storeSave(s, { source: src(), folder })).toThrow()
    }
    expect(() => storeList(s, { folder: '.trash' })).toThrow()
    mkdirSync(s.root, { recursive: true })
    symlinkSync(join(root, 'elsewhere'), join(s.root, 'out'))
    expect(() => storeSave(s, { source: src(), folder: 'out' })).toThrow(/outside/)
    expect(existsSync(join(root, 'elsewhere', 'receipt.pdf'))).toBe(false)
  })

  test('moves without overwriting, and deletes to the trash', () => {
    storeSave(s, { source: src(), folder: 'a' })
    expect(storeMove(s, { from: 'a/receipt.pdf', to: 'b/c/dec.pdf' })).toMatch(/Moved/)
    expect(() => storeMove(s, { from: 'b/c/dec.pdf', to: 'b/c' })).toThrow(/already exists/)
    expect(() => storeMove(s, { from: 'b', to: 'b/c/b' })).toThrow(/inside itself/)
    expect(() => storeMove(s, { from: 'nope', to: 'x' })).toThrow(/nothing at/)
    expect(storeDelete(s, { path: 'b/c/dec.pdf' })).toMatch(/Deleted/)
    expect(existsSync(join(s.root, 'b', 'c', 'dec.pdf'))).toBe(false)
    const trashed = readdirSync(join(s.root, '.trash'))
    expect(trashed).toHaveLength(1)
    expect(trashed[0]).toEndWith(' dec.pdf')
    expect(storeList(s, {})).not.toMatch(/trash/)
  })
})

describe('expense ledger', () => {
  test('logs, refuses repeats, and totals in code', () => {
    storeSave(s, { source: src(), folder: 'receipts' })
    expect(logExpense(s, { amount: 142.5, merchant: 'Grocer', category: 'Groceries', date: '2026-12-05', receipt: 'receipts/receipt.pdf', note: 'weekly, with "quotes"' }))
      .toMatch(/Logged \$142\.50 at Grocer on 2026-12-05 under groceries\. 2026-12 so far: \$142\.50 in groceries, \$142\.50 in all\./)
    expect(logExpense(s, { amount: 142.5, merchant: 'grocer', category: 'groceries', date: '2026-12-05' })).toMatch(/Not logged/)
    expect(logExpense(s, { amount: 142.5, merchant: 'Grocer', category: 'groceries', date: '2026-12-05', allow_duplicate: true })).toMatch(/\$285\.00 in groceries/)
    expect(logExpense(s, { amount: -20, merchant: 'Pet Shop', category: 'pets', date: '2026-12-02' })).toMatch(/-\$20\.00.*"pets" is a new category/)
    logExpense(s, { amount: 9, merchant: 'Cafe', category: 'dining', date: '2026-11-30' })

    const ledger = readFileSync(join(s.root, 'expenses', 'ledger.csv'), 'utf8').split('\n')
    expect(ledger[0]).toBe('date,amount,merchant,category,paid_by,note,receipt')
    expect(ledger[1]).toBe('2026-12-05,142.50,Grocer,groceries,,"weekly, with ""quotes""",receipts/receipt.pdf')

    const report = expenseReport(s, { from: '2026-12-01', to: '2026-12-31' })
    expect(report).toMatch(/\$265\.00 across 3 items/)
    expect(report).toMatch(/groceries: \$285\.00 \(2\)/)
    expect(report).toMatch(/pets: -\$20\.00 \(1\)/)
    expect(report).toContain('weekly, with "quotes"')
    expect(report).not.toMatch(/Cafe/)
    expect(expenseReport(s, { from: '2026-12-01', to: '2026-12-31', category: 'pets' })).toMatch(/-\$20\.00 across 1 item\./)
    expect(expenseReport(s, { from: '2026-11-01', to: '2026-12-31', merchant: 'caf' })).toMatch(/\$9\.00 across 1 item\./)
    expect(expenseReport(s, { from: '2025-01-01', to: '2025-01-31' })).toMatch(/No expenses logged/)
  })

  test('rejects bad input', () => {
    expect(() => logExpense(s, { amount: 1, merchant: 'a', category: 'b', date: '2026-02-31' })).toThrow(/real date/)
    expect(() => logExpense(s, { amount: 'lots', merchant: 'a', category: 'b' })).toThrow(/amount/)
    expect(() => logExpense(s, { amount: 0, merchant: 'a', category: 'b' })).toThrow(/amount/)
    expect(() => logExpense(s, { amount: 1, merchant: '', category: 'b' })).toThrow(/merchant/)
    expect(() => logExpense(s, { amount: 1, merchant: 'a', category: 'b', receipt: 'nope.pdf' })).toThrow(/no stored file/)
    expect(() => expenseReport(s, { from: '2026-12-31', to: '2026-12-01' })).toThrow(/after/)
  })

  test('a hand-edited bad line is reported, not counted, and the ledger cannot be deleted', () => {
    logExpense(s, { amount: 5, merchant: 'Cafe', category: 'dining', date: '2026-12-01' })
    const file = join(s.root, 'expenses', 'ledger.csv')
    writeFileSync(file, readFileSync(file, 'utf8') + 'yesterday,five,Cafe,dining,,,')
    expect(expenseReport(s, { from: '2026-12-01', to: '2026-12-31' })).toMatch(/\$5\.00 across 1 item\.[\s\S]*1 ledger line could not be read/)
    expect(logExpense(s, { amount: 6, merchant: 'Cafe', category: 'dining', date: '2026-12-02' })).toMatch(/\$11\.00 in dining/)
    expect(() => storeDelete(s, { path: 'expenses/ledger.csv' })).toThrow(/can't be deleted/)
  })
})

describe('file store access', () => {
  test('off by default; on for the listed chats, or every chat when none are listed', async () => {
    const skills = (await loadSkills()).filter(k => k.name.startsWith('store_') || k.name.includes('expense'))
    expect(skills).toHaveLength(6)
    const base = config()
    const ctx = (chatGuid: string) => ({ isAdmin: false, chatGuid })
    for (const k of skills) {
      expect(availableTo(k, ctx('iMessage;+;chat111'), base)).toBe(false)
      const listed = { ...base, files: { enabled: true, chats: ['iMessage;+;chat111'] } }
      expect(availableTo(k, ctx('iMessage;+;chat111'), listed)).toBe(true)
      expect(availableTo(k, ctx('iMessage;-;+15555550199'), listed)).toBe(false)
      expect(availableTo(k, ctx('iMessage;-;+15555550199'), { ...base, files: { enabled: true, chats: [] } })).toBe(true)
    }
    setConfigForTests(null)
  })

  test("a chat is denied its own store's trash, and never sees another chat's folder", () => {
    const p = permissionsFor('chatA', false)
    expect(p.deny).toContain('Read(~/hal-chats/chatA/files/.trash/**)')
    expect(p.deny).toContain('Edit(~/hal-chats/chatA/files/.trash/**)')
    expect(p.allow.filter(a => a.includes('hal-chats'))).toEqual(['Read(~/hal-chats/chatA/**)', 'Edit(~/hal-chats/chatA/**)'])
  })
})
