import test from 'node:test'
import assert from 'node:assert/strict'
import { PluginKnowledgeIndex } from '../lib/ai/knowledge/PluginKnowledgeIndex.js'
import { KnowledgeRetriever } from '../lib/ai/knowledge/KnowledgeRetriever.js'

function makePlugin(properties) {
  return Object.assign(function pluginHandler() {}, properties)
}

test('AI feature lookup withholds owner commands and refuses direct help lookup', () => {
  const previousPlugins = global.plugins
  global.plugins = {
    'plugins/owner/owner-transferdb.js': makePlugin({
      command: /^(transferdb|tfdb|move)$/i,
      help: ['transferdb'],
      desc: 'Memindahkan data akun ke nomor baru.',
      tutorial: ['.transferdb nomor_lama|nomor_baru'],
      owner: true
    })
  }

  try {
    const index = new PluginKnowledgeIndex()
    const query = 'cara memindahkan data akun gimana'

    assert.equal(index.getRestrictedCommand(query, {})?.primaryCmd, 'transferdb')
    assert.deepEqual(index.searchRelevantPlugins(query), [])
    assert.equal(index.buildAIPluginContext(query), '')
    const restrictedCommand = index.getRestrictedCommand(query, {})
    assert.equal(index.formatHelpLookupResponse('transferdb'), 'Perintah ini khusus untuk Owner.')
    assert.equal(index.getAccessDeniedResponse(restrictedCommand), 'Perintah ini khusus untuk Owner.')
    assert.doesNotMatch(index.formatHelpLookupResponse('transferdb'), /Nenel|jadi kalau mau pakai/i)

    const retriever = new KnowledgeRetriever()
    assert.equal(retriever.getRestrictedCommand(query, {})?.primaryCmd, 'transferdb')
    assert.equal(retriever.getAccessDeniedResponse(restrictedCommand), index.getAccessDeniedResponse(restrictedCommand))

    const ownerAccess = { isOwner: true, isROwner: true }
    assert.equal(index.getRestrictedCommand(query, ownerAccess), null)
    assert.match(index.buildAIPluginContext(query, ownerAccess), /transferdb/i)
    assert.match(index.formatHelpLookupResponse('transferdb', '.', ownerAccess), /nomor_lama/)
  } finally {
    global.plugins = previousPlugins
  }
})

test('command lookup respects admin, premium, and chat-context access', () => {
  const previousPlugins = global.plugins
  global.plugins = {
    'plugins/group/group-admin-tool.js': makePlugin({
      command: 'admintool',
      help: ['admintool'],
      admin: true,
      group: true
    }),
    'plugins/tools/private-tool.js': makePlugin({
      command: 'privatetool',
      help: ['privatetool'],
      private: true,
      premium: true
    })
  }

  try {
    const index = new PluginKnowledgeIndex()

    assert.equal(index.getRestrictedCommand('admintool', {})?.primaryCmd, 'admintool')
    assert.equal(index.getRestrictedCommand('admintool', { isAdmin: true, isGroup: true }), null)
    assert.equal(index.getRestrictedCommand('admintool', { isAdmin: true })?.primaryCmd, 'admintool')

    assert.equal(index.getRestrictedCommand('privatetool', { isPrems: true, isGroup: true })?.primaryCmd, 'privatetool')
    assert.equal(index.getRestrictedCommand('privatetool', { isPrems: true, isGroup: false }), null)
    assert.equal(
      index.formatHelpLookupResponse('privatetool'),
      'Perintah ini hanya bisa digunakan di chat pribadi dan khusus untuk pengguna Premium. Untuk info akses Premium, ketik *.donasi*.'
    )
    assert.equal(
      index.formatHelpLookupResponse('privatetool', '!', { isGroup: false }),
      'Perintah ini khusus untuk pengguna Premium. Untuk info akses Premium, ketik *!donasi*.'
    )
  } finally {
    global.plugins = previousPlugins
  }
})
