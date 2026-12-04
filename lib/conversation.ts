import { buildContext, type Session, type Work, type ContextExtras } from "./domain";
import type { openStore } from "./store";
import { complete } from "./model";
import { queryVector } from "./embedding";
export type StudioStore=ReturnType<typeof openStore>;
export async function retrieve(db:StudioStore,work:Work,s:Session,query:string) {
  const {vector,ms}=await queryVector(query);
  const start=performance.now();
  const docs=db.knowledge.search(work,s.characterId??work.characters[0].id,query,vector);
  const old=db.history.search(s,query,vector);
  return {memories:db.memory.items(s.id,query,vector),hits:[...old,...docs.hits].sort((a,b)=>a.rank-b.rank),excluded:docs.excluded,timings:{向量化:ms,检索:Math.round(performance.now()-start)}};
}
const recalling = new Set<string>();
export const isRecalling = (id:string)=>recalling.has(id);
function recallQuery(text:string){
  try {
    const value=JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi,""));
    return typeof value.recall==="string" ? value.recall.trim().slice(0,300) : "";
  }catch{return ""}
}
export async function converse(db:StudioStore,work:Work,s:Session,input:string,model=complete){
  const epoch=db.epoch(s.id);
  const retrieval=await retrieve(db,work,s,input+" "+(s.messages.filter(m=>m.role==="assistant").at(-1)?.content.slice(-240)??""));
  const extras:ContextExtras={...retrieval,summary:db.history.summary(s.id),budget:Number(process.env.CONTEXT_CHAR_BUDGET)||12000};
  const enabled=process.env.ACTIVE_RECALL!=="false" && s.messages.length>20;
  if(enabled)extras.instruction='如果玩家问及早前对话而现有资料缺少答案，可以用一次回忆工具。只返回 {"recall":"检索早前原话的关键词或同义词"}。已有答案时直接回复。';
  let context=buildContext(work,s,input,extras);
  const start=performance.now();
  let reply=await model(context.messages);
  let recall:Session["turns"][number]["recall"];
  const query=enabled && recallQuery(reply.content);
  if(query){
    recalling.add(s.id);
    try{
      const found=await retrieve(db,work,s,query);
      recall={query,hits:found.hits,firstPrompt:reply.sdkPrompt??JSON.stringify(context.messages),firstModel:reply.model};
      const unique=new Map([...found.hits,...retrieval.hits].map(h=>[h.id,h]));
      context=buildContext(work,s,input,{...extras,hits:[...unique.values()],
        instruction:"已按「"+query+"」回忆过一次，请直接用角色口吻回复；找不到依据就说明记不清。",
        timings:{...extras.timings,回忆检索:found.timings.检索+found.timings.向量化}});
      reply=await model(context.messages);
      if(recallQuery(reply.content))throw new Error("角色重复请求回忆，请重新发送");
    }finally{recalling.delete(s.id)}
  }
  context.ledger.timings["模型"]=Math.round(performance.now()-start);
  s.messages.push({role:"user",content:input},{role:"assistant",content:reply.content});
  s.turns.push({input,recall,model:reply.model,sdkPrompt:reply.sdkPrompt,context,reply:reply.content});
  if(epoch!==db.epoch(s.id))throw new Error("记忆已发生删除，请重新发送");
  return db.persist(s);
}
