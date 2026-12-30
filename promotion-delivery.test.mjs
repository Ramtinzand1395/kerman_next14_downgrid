import { test } from "node:test";
import assert from "node:assert/strict";
import { pageOf, running, matchesAudience } from "./lib/promotions/policy.ts";
import { shippingFee } from "./validations/shippingFee.ts";
import { calculateShippingInfo, DEFAULT_SHIPPING_SETTINGS, createOrderShippingSnapshot } from "./lib/shipping.ts";

test("independent targets including checkout and loyalty", () => {
  for (const [path, step, expected] of [
    ["/",1,"home"], ["/product/test",1,"product"], ["/products",1,"shop"],
    ["/category/test",1,"category"], ["/my-profile",9,"club"], ["/my-profile",1,"profile"],
    ["/cart",1,"cart"], ["/cart",3,"checkout"], ["/services",1,"services"], ["/services/ps5",1,"service"],
  ]) assert.equal(pageOf(path, step), expected);
});

test("inclusive start and exclusive end", () => {
  for (const t of [9,10,19,20]) assert.equal(running(new Date(10), new Date(20), t), t>=10 && t<20);
});

test("guest, account, purchase and explicit targeting", () => {
  assert.equal(matchesAudience("guest",null,[],false),true);
  assert.equal(matchesAudience("member",null,[],false),false);
  assert.equal(matchesAudience("customer","a",[],true),true);
  assert.equal(matchesAudience("new","a",[],true),false);
  assert.equal(matchesAudience("selected","a",["b"],false),false);
  assert.equal(matchesAudience("selected","a",["a"],false),true);
});

for (const value of [0,"0","09",9,90000]) test("local fee " + JSON.stringify(value), () => {
  const settings = structuredClone(DEFAULT_SHIPPING_SETTINGS);
  settings.localDelivery.feeToman = shippingFee.parse(value);
  const address = { province:"کرمان", city:"کرمان", postalCode:"7616912345" };
  const method = calculateShippingInfo(address,"kerman_local",settings);
  assert.equal(method.feeToman, Number(value));
  assert.equal(createOrderShippingSnapshot(method,address).feeToman, Number(value));
  assert.equal(250000 + (method.feeToman ?? 0), 250000 + Number(value));
});

test("blank form normalizes to zero, malformed API fees rejected", () => {
  assert.equal(shippingFee.parse(Number("")),0);
  for (const input of ["",null,-1,"-1","bad",false,1.1,100000001])
    assert.equal(shippingFee.safeParse(input).success,false);
});
