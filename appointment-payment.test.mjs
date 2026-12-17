import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { loadApplication } from './scripts/test-load-application.mjs';
import * as courierPolicy from './lib/appointments/courier-policy.ts';
const require = createRequire(import.meta.url);
const id = 'a'.repeat(24);

function load(path, deps, fetch) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', 'fetch', code)(name => {
    const dep = deps[name] ?? require(name);
    return Object.hasOwn(dep, 'default') ? {__esModule: true, ...dep} : dep;
  }, loaded, loaded.exports, fetch);
  return loaded.exports;
}
function harness({ current, auth = {userId: id} } = {}) {
  const calls = [];
  const fixture = current === undefined
    ? {_id:id, user:id, status:'completed', trackingCode:'KA1', phone:'09123456789', pricing:{known:true,finalAmount:125000}, payment:{status:'unpaid'}}
    : current;
  const Appointment = {
    findOne: filter => { calls.push(['read',filter]); return {lean:async()=>fixture}; },
  };
  const gateway = async () => assert.fail("Issuing a checkout link must not call the gateway");
  const checkout = load('./lib/appointments/checkout.ts', {
    './courier-policy': courierPolicy,
    '@/model/Appointment': {default:Appointment}, '@/lib/storeIdentity': {createStoreIdentitySnapshot:()=>({})},
  });
  const payment = load('./lib/appointments/payment-link.ts', {
    '@/model/Appointment': {default:Appointment},
    '@/lib/mongodb': {default:async()=>{}},
    '@/lib/baseUrl': {getSiteUrl:()=> 'https://example.test'},
    '@/lib/profileRoutes': {serviceCheckoutPath: appointmentId => `/cart?appointment=${appointmentId}`},
    './checkout': checkout,
  }, gateway);
  const route = load('./app/api/profile/appointments/[id]/payment/route.ts', {
    '@/lib/loyalty/api': {requireUser: async()=>auth, withRateLimit:()=>null, fail:(error,status)=>({error,status}), ok:data=>({status:200,data})},
    '@/lib/appointments/payment-link': {createAppointmentPaymentLink:payment.createAppointmentPaymentLink},
  }, gateway);
  return {post:()=>route.POST(new Request('https://example.test', {method:'POST',body:'{"amount":1}'}), {params:{id}}),calls};
}

test('checkout link requires session, ownership, completion and an unpaid reviewed amount', async () => {
  assert.equal((await harness({auth:{error:{status:401}}}).post()).status,401);
  assert.equal((await harness({current:null}).post()).status,404);
  assert.equal((await harness({current:{status:'confirmed'}}).post()).status,409);
  assert.equal((await harness({current:{payment:{status:'paid'}}}).post()).status,409);
  assert.equal((await harness({current:{status:'completed',pricing:{known:true,finalAmount:0}}}).post()).status,409);
});

test('in-store appointment does not issue an online checkout link', async () => {
  const result = await harness({current: {
    _id: id, fulfillment: 'in_store', status: 'completed',
    pricing: {known: true, finalAmount: 125000}, payment: {status: 'unpaid'},
  }}).post();
  assert.equal(result.status, 409);
});

test('in-store handoff records payment once and uses the manual delivery SMS pattern', async () => {
  const timestamp = new Date();
  const appointment = {
    _id: id, user: id, fulfillment: 'in_store', status: 'completed',
    trackingCode: 'KA1', phone: '09123456789', customerName: 'Test',
    device: 'ps5', updatedAt: timestamp, storeOrderRegisteredAt: timestamp,
    pricing: {known: true, finalAmount: 125000}, payment: {status: 'pending'},
    toObject() { return {...this}; },
  };
  const outbox = [];
  let writes = 0;
  const loadRoute = loadApplication({
    '@/lib/mongodb': async () => {},
    '@/lib/account-email': {accountMutationIsSameOrigin: () => true},
    '@/lib/loyalty/api': {
      requireAppointmentOperator: async () => ({userId: id}),
      fail: (error, status) => ({error, status}), ok: data => ({data, status: 200}),
    },
    '@/lib/notifications/service': {notifyUser: async () => {}},
    '@/lib/sms/business': {deliverBusinessSms: async event => { outbox.push(event); return {state: 'sent'}; }},
    '@/model/Appointment': {
      findById: async () => appointment,
      findOneAndUpdate: async (filter, update) => {
        assert.equal(filter.storeOrderDeliveredAt, null);
        assert.deepEqual(filter['payment.status'].$in, [null, 'unpaid', 'failed']);
        assert.equal(filter.updatedAt, appointment.updatedAt);
        writes++;
        Object.assign(appointment, update.$set, {updatedAt: new Date(+timestamp + 1)});
        return appointment;
      },
    },
  });
  const { PATCH } = loadRoute('app/api/admin/appointments/[id]/route');
  const deliver = () => PATCH(new Request('https://example.test', {
    method: 'PATCH', body: JSON.stringify({deliverStoreOrder: true, expectedUpdatedAt: timestamp.toISOString()}),
  }), {params: Promise.resolve({id})});

  assert.equal((await deliver()).status, 409);
  assert.equal(writes, 0);
  appointment.payment = {status: 'unpaid'};
  assert.equal((await deliver()).status, 200);
  assert.deepEqual(appointment.payment, {status: 'paid', method: 'in_store', amount: 125000, paidAt: appointment.storeOrderDeliveredAt});
  assert.equal((await deliver()).status, 200);
  assert.equal(writes, 1);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].bodyId, 323178);
});

test('payment link leads to the existing service checkout without submitting a payment', async () => {
  const h=harness();
  const result=await h.post();
  assert.equal(result.status,200);
  assert.deepEqual(h.calls,[['read',{_id:id,reservationFinalizedAt:{$ne:null},user:id}]]);
  assert.equal(result.data.url,`https://example.test/cart?appointment=${id}`);
});

test('legacy gateway callback verifies stored amount and duplicate callbacks do not repeat notifications', async (t) => {
  const previous = process.env.ZARINPAL_MERCHANT_ID;
  process.env.ZARINPAL_MERCHANT_ID = 'test-merchant';
  t.after(() => {
    if (previous === undefined) delete process.env.ZARINPAL_MERCHANT_ID;
    else process.env.ZARINPAL_MERCHANT_ID = previous;
  });
  let paid=false, notices=0, amount;
  const route=load('./app/api/appointments/payment/verify/route.ts', {
    '@/lib/mongodb': {default:async()=>{}}, '@/lib/baseUrl':{getSiteUrl:()=> 'https://example.test'},
    'next/server':{NextResponse:{redirect:url=>({url:String(url)})}},
    '@/lib/notifications/service':{notifyUser:async()=>{notices++;},notifyAdmins:async()=>{notices++;}},
    '@/model/Appointment':{default:{
      findOne:()=>({lean:async()=>({_id:id,user:id,trackingCode:'KA1',payment:{amount:125000,status:paid?'paid':'pending'}})}),
      findOneAndUpdate:async()=>{if(paid)return null;paid=true;return {_id:id};},
    }},
  },async (_url,options)=>{amount=JSON.parse(options.body).amount;return {ok:true,json:async()=>({data:{code:100,ref_id:42}})};});
  const req=new Request('https://example.test?Authority=Atest123&Status=OK');
  assert.match((await route.GET(req)).url,/servicePayment=paid/);
  assert.equal(amount,1250000);
  await route.GET(req);
  assert.equal(notices,2);
});
