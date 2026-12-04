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
  return {hits:[...old,...docs.hits].sort((a,b)=>a.rank-b.rank),excluded:docs.excluded,timings:{向量化:ms,检索:Math.round(performance.now()-start)}};
}
export async function converse(db:StudioStore,work:Work,s:Session,input:string,model=complete){
  const retrieval=await retrieve(db,work,s,input+" "+(s.messages.filter(m=>m.role==="assistant").at(-1)?.content.slice(-240)??""));
  const extras:ContextExtras={...retrieval,summary:db.history.summary(s.id),budget:Number(process.env.CONTEXT_CHAR_BUDGET)||12000};
  const context=buildContext(work,s,input,extras);
  const start=performance.now(),reply=await model(context.messages);
  context.ledger.timings["模型"]=Math.round(performance.now()-start);
  s.messages.push({role:"user",content:input},{role:"assistant",content:reply.content});
  s.turns.push({input,model:reply.model,sdkPrompt:reply.sdkPrompt,context,reply:reply.content});
  return db.persist(s);
}
