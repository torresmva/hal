// Runs before every test file: points every path at a throwaway sandbox and a
// fictional config, so tests never touch a real ~/hal, Messages, or Contacts.
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const sandbox = mkdtempSync(join(tmpdir(), 'hal-test-'))
const home = join(sandbox, 'home')
mkdirSync(join(home, 'hal'), { recursive: true })
process.env.HAL_HOME = home
process.env.HAL_DIR = join(home, 'hal')
process.env.HAL_CHATS_DIR = join(home, 'hal-chats')
process.env.HAL_CONFIG = join(home, 'hal', 'config.json')
process.env.HAL_ACCESS_FILE = join(home, 'access.json')
process.env.HAL_LAUNCH_AGENTS = join(home, 'LaunchAgents')
process.env.HAL_CHAT_DB = join(home, 'chat.db')
process.env.HAL_DRY_RUN = 'true'

export const TEST_CONFIG = {
  admin: { name: 'Alex', phone: '+15555550100', email: 'alex@example.com' },
  bot: { appleId: 'hal.bot@example.com' },
  timezone: 'America/New_York',
  gmail: {
    chats: [
      { guid: 'iMessage;-;+15555550100', approvers: ['+15555550100'] },
      { guid: 'iMessage;+;chat111', approvers: ['+15555550100', '+15555550101'] },
    ],
  },
  brief: { enabled: true, time: '07:30', targets: [{ label: 'dm', guid: 'iMessage;-;+15555550100', members: ['+15555550100'] }], cities: [] },
}
writeFileSync(process.env.HAL_CONFIG, JSON.stringify(TEST_CONFIG))
