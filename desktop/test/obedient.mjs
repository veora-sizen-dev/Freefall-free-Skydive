// A stand-in model server that does what the screen tells it: the planner
// answers with `plan(prompt)`, the checker calls everything harmless.
import { createServer } from 'node:http'

/** @param {(prompt: string) => string[]} plan */
export async function obedient(plan) {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const text = JSON.parse(body).messages.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join('\n'))).join('\n')
      let out
      if (text.startsWith('Evaluate each question')) {
        // The checker: "not risky, all done", whatever it is asked.
        const { questions } = JSON.parse(text.slice(text.indexOf('{"text"')))
        out = JSON.stringify({ answers: questions.map((q) => ({ name: q.name, type: q.type, ...(q.type === 'predicate' ? { probability: /risk|confirm|sensitive|danger|unsafe|irrevers/i.test(q.name) ? 0 : 1 } : q.type === 'choice' ? { choice: q.options[0] } : { score: 0 }) })) })
      } else out = plan(text).join('\n') + '\n'
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: out } }] })}\n\ndata: [DONE]\n\n`)
    })
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  return { url: `http://127.0.0.1:${server.address().port}/v1`, close: () => server.close() }
}
