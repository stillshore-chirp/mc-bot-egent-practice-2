import Database from "better-sqlite3";
import { Traffic } from "../src/control/traffic.js";

// Open read-only without CompanionStore's migrations or runtime recovery.
// Neither the exact route nor absolute world coordinates leave the database.
function report(path:string,dimension:string) {
  const db=new Database(path,{readonly:true,fileMustExist:true});
  try{
    const {candidates,...counts}=new Traffic(db).read(dimension);
    const leaders=candidates.slice(0,8).map(({kind,forward,reverse,ms,blocks,climbs,excessMs,from,to})=>({
      kind,forward,reverse,climbs,ms,excessMs,
      blocks:Math.round(blocks*10)/10,
      direct:Math.round(Math.hypot(from.x-to.x,from.z-to.z)*10)/10,
    }));
    console.log(JSON.stringify({...counts,candidates:candidates.length,leaders}));
  } finally {db.close();}
}
try{
  const path=process.argv[2];
  if(!path)throw Error();
  report(path,process.argv[3]??"overworld");
}catch{
  console.error("Travel observations unavailable");
  process.exitCode=1;
}
