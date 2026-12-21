import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAS_TEST_DB } from './setup';
import { prisma } from '@/lib/prisma';
import * as orders from '@/modules/orders/orders.service';
import * as settings from '@/modules/settings/settings.service';
import * as sd from '@/modules/crm/salesdrive/salesdrive.client';
import { CrmRateLimitError } from '@/modules/crm/salesdrive/salesdrive.rate-limiter';

describe.skipIf(!HAS_TEST_DB)('Повторная проверка отказа перед кликом', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await prisma.$executeRawUnsafe('TRUNCATE orders, supplies, customers, tickets, app_settings RESTART IDENTITY CASCADE');
    await settings.update('refusalMonitoring', { enabled: false, statusIds: [77], useRejectionReason: true });
    vi.spyOn(sd, 'listOrders').mockResolvedValue({ data: [{id: 101, statusId: 3}] });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await settings.update('refusalMonitoring', {enabled: false, statusIds: [], useRejectionReason: true});
    await prisma.$disconnect();
  });
  async function add(enabled = true, originalId = '101') {
    return prisma.order.create({data: {
      originalId, autoOrder: true, ttnMode:'SUPPLIER_TTN',
      customer:{create:{first_name:'Test'}}, supplier:{create:{name:'Test', ...(enabled && {checkCrmBeforeSubmit:true})}}
    }});
  }
  const take = () => orders.claimNext({supportsCrmRecheck:true}, undefined);
  const get = (id:number) => prisma.order.findUniqueOrThrow({where:{id}});
  async function prepare() {
    const row=await add();
    const task=(await take())!;
    expect(task.supplier?.checkCrmBeforeSubmit).toBe(true);
    return { ...row, token:task.claimToken, submit:()=>orders.heartbeat(row.id,task.claimToken,{beforeSubmit:true}) };
  }
  it('не затрагивает других поставщиков и пропускает старых исполнителей', async () => {
    await add();
    const off = await add(false, '102');
    const task = (await orders.claimNext({}, undefined))!;
    expect(task.id).toBe(off.id);
    expect(await orders.claimNext({},undefined)).toBeNull();
    expect((await orders.heartbeat(task.id, task.claimToken, {beforeSubmit:true})).ok).toBe(true);
    expect(sd.listOrders).not.toHaveBeenCalled();
  });
  it('проверяет одну заявку перед отправкой, без запросов по ходу заполнения', async () => {
    const o=await prepare();
    await orders.heartbeat(o.id,o.token,{step:'Оформление'});
    expect(sd.listOrders).not.toHaveBeenCalled();
    expect(await o.submit()).toMatchObject({ok:true,crmChecked:true});
    expect(sd.listOrders).toHaveBeenCalledTimes(1);
    expect(sd.listOrders).toHaveBeenCalledWith(expect.objectContaining({filter:{id:{from:'101',to:'101'}}}),expect.anything());
    expect(await get(o.id)).toMatchObject({taskStatus:'PROCESSING',claimToken:o.token,crmStatusId:3});
  });
  it.each([{id:'101',statusId:'77'}, {id:101,statusId:3,rejectionReasonId:5}])('снимает задание по отказу %j независимо от фонового опроса', async raw => {
    const o=await prepare();
    vi.mocked(sd.listOrders).mockResolvedValue({data:[raw]});
    await expect(o.submit()).rejects.toMatchObject({status:409});
    expect(await get(o.id)).toMatchObject({taskStatus:'CANCELED',canceledBy:'REFUSAL',refusalStage:'BEFORE_SUPPLIER',claimToken:null,placedAt:null});
    expect(await prisma.supplierCancellation.count()).toBe(0);
    expect(await take()).toBeNull();
    expect(await prisma.ticket.count({where:{orderId:o.id}})).toBe(1);
  });
  it('учитывает выключенную проверку причины',async()=>{
    await settings.update('refusalMonitoring',{useRejectionReason:false});
    const o=await prepare();
    vi.mocked(sd.listOrders).mockResolvedValue({data:[{id:101,statusId:3,rejectionReasonId:5}]});
    await expect(o.submit()).resolves.toMatchObject({ok:true,crmChecked:true});
  });
  it.each([[],[{id:101}], [{id:102,statusId:3}], [{id:101,statusId:3},{id:101,statusId:77}]].map(data=>({data})))('оставляет в очереди при неполном ответе %j',async response=>{
    const o=await prepare();
    vi.mocked(sd.listOrders).mockResolvedValue(response);
    await expect(o.submit()).rejects.toMatchObject({status:409});
    expect(await get(o.id)).toMatchObject({taskStatus:'NEW',claimToken:null,refusedAt:null,attempts:0});
    expect((await get(o.id)).retryAt!.getTime()).toBeGreaterThan(Date.now()+290000);
    expect(await take()).toBeNull();
  });
  it('ждёт окончания лимита CRM и не учитывает сбой в ошибках поставщика',async()=>{
    const o=await prepare();
    const at = new Date(Date.now()+3600000);
    vi.mocked(sd.listOrders).mockRejectedValue(new CrmRateLimitError('day',at));
    await expect(o.submit()).rejects.toMatchObject({status:409});
    expect(await get(o.id)).toMatchObject({taskStatus:'NEW',attempts:0,retryAt:at});
  });
  it('проверяет право на задание ещё раз после запроса',async()=>{
    const o=await prepare();
    vi.mocked(sd.listOrders).mockImplementation(async()=>{
      await prisma.order.update({where:{id:o.id},data:{claimToken:'changed'}});
      return {data:[{id:101,statusId:77}]};
    });
    await expect(o.submit()).rejects.toMatchObject({status:409});
    expect(await get(o.id)).toMatchObject({taskStatus:'PROCESSING',claimToken:'changed',refusedAt:null});
  });
  it('учитывает отказ из фонового опроса во время запроса',async()=>{
    const o=await prepare();
    vi.mocked(sd.listOrders).mockImplementation(async()=>{
      await prisma.order.update({where:{id:o.id},data:{refusedAt:new Date()}});
      return {data:[{id:101,statusId:3}]};
    });
    await expect(o.submit()).rejects.toMatchObject({status:409});
    expect(await get(o.id)).toMatchObject({taskStatus:'CANCELED',claimToken:null});
  });
});
