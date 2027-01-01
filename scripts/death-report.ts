import {deathReport} from "../src/player/death-report.js";
try {
 const [path,flag,when,...rest]=process.argv.slice(2);
 if(!path||rest.length||(flag!==undefined&&(flag!=="--at"||!when||new Date(when).toISOString()!==when)))throw new Error();
 const result=deathReport(path,when?Date.parse(when):undefined);
 console.log(JSON.stringify(result,null,2));
 if(result.status!=="found"&&result.status!=="index")process.exitCode=1;
}catch{
 console.error("Cannot read death evidence. Usage: tsx scripts/death-report.ts DATABASE [--at ISO_UTC_FROM_INDEX]");
 process.exitCode=2;
}
