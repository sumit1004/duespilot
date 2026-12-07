// Opt-in: one live Gemini interpretation, stored only in QA. The click-to-chat channel has no external sender.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import request from 'supertest'
import {createApp} from '../backend/server.js'
import {env,query,one,pool} from '../backend/db.js'
if(!/_(qa|test)$/.test(env.DB_NAME||''))throw Error('Use an isolated QA schema.')
env.LIVE_EMAIL_ENABLED='false'
delete env.WORKFORCE_WA_TOKEN
let owner
try{
 const client=request.agent(createApp())
 const {body:{csrf}}=await client.get('/api/auth/me')
 const r=await client.post('/api/auth/signup').set('X-CSRF-Token',csrf).send({name:'Workforce QA',business:'Workforce QA',email:randomUUID()+'@example.invalid',password:'StrongPassword99!',confirm:'StrongPassword99!'})
 assert.equal(r.status,201,r.text);owner=r.body.user
 const call=(method,path,payload)=>client[method]('/api/workforce'+path).set('X-CSRF-Token',r.body.csrf).send(payload)
 assert.equal((await call('post','/workers',{name:'QA Worker',mobile:'+12025550123',consent:true})).status,201)
 assert.equal((await call('patch','/settings',{channel:'manual'})).status,200)
 const reply=await call('post','/assistant',{key:randomUUID(),instruction:'Send a holiday notice to all workers'})
 const audit=await one("SELECT status,http_status FROM ai_requests WHERE business_id=? AND operation='workforce_instruction' ORDER BY id DESC LIMIT 1",[owner.business_id])
 assert.equal(reply.status,200,'Workforce assistant HTTP '+reply.status+'; provider status '+JSON.stringify(audit))
 assert.equal(audit.status,'Success')
 const [job]=await query('SELECT channel,template FROM workforce_notifications WHERE business_id=?',[owner.business_id])
 assert.equal(job.channel,'manual');assert.equal(job.template,'holiday')
 console.log('Live Gemini interpreted the holiday notice. One QA campaign queued for manual handoff.')
}finally{if(owner)await query('DELETE FROM users WHERE id=?',[owner.id]);await pool.end()}
