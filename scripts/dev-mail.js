// Local development mail catcher (no Docker needed). Listens on SMTP localhost:1025,
// accepts any message and prints it, so verification / reset links can be copied from here.
// Usage: node scripts/dev-mail.js   (matches SMTP_HOST=localhost, SMTP_PORT=1025 in .env)
const net = require('net')
const fs = require('fs')
const path = require('path')

const OUT = path.join(__dirname, '..', 'dev-mail.log')

net.createServer((socket) => {
  let inData = false
  let buf = ''
  let message = ''
  const send = (line) => socket.write(`${line}\r\n`)
  send('220 dev-mail ready')
  socket.on('data', (chunk) => {
    buf += chunk.toString('utf8')
    let idx
    while ((idx = buf.indexOf('\r\n')) !== -1) {
      const line = buf.slice(0, idx)
      buf = buf.slice(idx + 2)
      if (inData) {
        if (line === '.') {
          inData = false
          const decoded = message.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
          const entry = `\n===== ${new Date().toISOString()} =====\n${decoded}\n`
          fs.appendFileSync(OUT, entry)
          console.log(entry)
          message = ''
          send('250 OK queued')
        } else {
          message += `${line.startsWith('..') ? line.slice(1) : line}\n`
        }
        continue
      }
      const cmd = line.slice(0, 4).toUpperCase()
      if (cmd === 'EHLO') { socket.write('250-dev-mail\r\n250 AUTH PLAIN LOGIN\r\n') }
      else if (cmd === 'HELO' || cmd === 'MAIL' || cmd === 'RCPT' || cmd === 'RSET' || cmd === 'NOOP') send('250 OK')
      else if (cmd === 'AUTH') send('235 Authentication successful')
      else if (cmd === 'DATA') { inData = true; send('354 End data with <CR><LF>.<CR><LF>') }
      else if (cmd === 'QUIT') { send('221 Bye'); socket.end() }
      else send('250 OK')
    }
  })
  socket.on('error', () => {})
}).listen(1025, '127.0.0.1', () => console.log('dev-mail listening on 127.0.0.1:1025 (messages also saved to backend/dev-mail.log)'))
