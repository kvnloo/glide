// The plugin's own data folder, `<HERMES_HOME>/plugin-data/glide/`, as Hermes'
// `plugin_data_dir` names it for the Python half (plugin_data.py). The pane files and the chart
// memory live under it.

import { homedir } from 'node:os'
import { join } from 'node:path'

const pluginData = (id: string, env: NodeJS.ProcessEnv) => join(env['HERMES_HOME'] || join(homedir(), '.hermes'), 'plugin-data', id)

export const dataDir = (env: NodeJS.ProcessEnv = process.env) => pluginData('glide', env)

/** Where the pane's PR list files go: Tern's `prs` plugin looks for them under upstream's name on a remote host. */
export const prListDir = (env: NodeJS.ProcessEnv = process.env) => pluginData('hermes-tern', env)
