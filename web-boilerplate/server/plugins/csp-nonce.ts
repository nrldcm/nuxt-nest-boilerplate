export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('render:html', (html, { event }) => {
    const nonce = (event.context as { cspNonce?: string }).cspNonce
    if (!nonce || import.meta.dev) return
    const tag = (chunk: string) => chunk.replace(/<script(?![^>]*\snonce=)/g, `<script nonce="${nonce}"`)
    html.head = html.head.map(tag)
    html.bodyPrepend = html.bodyPrepend.map(tag)
    html.body = html.body.map(tag)
    html.bodyAppend = html.bodyAppend.map(tag)
  })
})
