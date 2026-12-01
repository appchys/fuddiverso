import fs from 'node:fs'
import path from 'node:path'

const targetPath = path.resolve(
  process.cwd(),
  'node_modules/@whiskeysockets/baileys/lib/Socket/messages-recv.js'
)

if (!fs.existsSync(targetPath)) {
  console.log('[patch-baileys-status] messages-recv.js no encontrado, omitiendo.')
  process.exit(0)
}

let src = fs.readFileSync(targetPath, 'utf8')

if (src.includes("ws.on('CB:status'")) {
  console.log('[patch-baileys-status] CB:status ya está soportado en esta versión de Baileys.')
  process.exit(0)
}

const mapNeedle = "['notification', handleNotification]"
const wsNeedle = "ws.on('CB:notification', async (node) => {\n        await processNode('notification', node, 'handling notification', handleNotification);\n    });"

if (!src.includes(mapNeedle) || !src.includes(wsNeedle)) {
  console.warn('[patch-baileys-status] No se encontraron los anclajes esperados en messages-recv.js')
  process.exit(0)
}

const handleStatusFn = `
    const handleStatus = async (node) => {
        try {
            await sendMessageAck(node);
        }
        catch (error) {
            onUnexpectedError(error, 'acking status stanza');
        }
    };
`

src = src.replace(
  '    const offlineNodeProcessor = makeOfflineNodeProcessor(new Map([',
  `${handleStatusFn}    const offlineNodeProcessor = makeOfflineNodeProcessor(new Map([`
)

src = src.replace(
  mapNeedle,
  `${mapNeedle},\n        ['status', handleStatus]`
)

src = src.replace(
  wsNeedle,
  `${wsNeedle}\n    ws.on('CB:status', async (node) => {\n        await processNode('status', node, 'handling status', handleStatus);\n    });`
)

fs.writeFileSync(targetPath, src, 'utf8')
console.log('[patch-baileys-status] Parche CB:status aplicado correctamente en messages-recv.js')
