function c(t,r,o=`${r}s`){const e=typeof t=="string"&&t.trim()!==""?Number(t):t;return typeof e!="number"||Number.isNaN(e)?`${t} ${o}`:`${e.toLocaleString("en-US")} ${e===1?r:o}`}export{c};
