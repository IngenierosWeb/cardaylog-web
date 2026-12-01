// Browser-facing projections: omit archive paths, raw payloads and internal identifiers.
const details = rows => (Array.isArray(rows) ? rows : []).map(({label,value}) => ({label,value}));
const array = value => Array.isArray(value) ? value : [];

export function energyDevice({type,name,latestAt,metrics,history,series}) {
  return {
    type,name,latestAt,
    metrics:array(metrics).filter(row => Number.isFinite(row?.value)).map(({label,value,unit}) => ({label,value,unit})),
    history:{coverage:history?.coverage,blocks:history?.blocks,readings:history?.readings},
    series:array(series).map(({label,unit,points,estimatedTime,truncated}) => ({
      label,unit,estimatedTime:estimatedTime === true,truncated:truncated === true,
      points:array(points).filter(p => Number.isFinite(p?.value) && Number.isFinite(Date.parse(p.at)))
        .map(({at,value}) => ({at,value}))
    }))
  };
}
export function timelineEvent({id,type,title,date,summary,odometerKm,amountEur,details:fields,attachments,tripId}) {
  return {id,type,title,date,summary,odometerKm,amountEur,details:details(fields),tripId,
    attachments:(Array.isArray(attachments) ? attachments : []).map(({id,title,mimeType}) => ({id,title,mimeType}))};
}
export function tripView({id,date,endedAt,distanceKm,durationSeconds,samples,estimatedLiters,fuelCoveredSeconds,
  summary,details:fields,routeSegments,routeTruncated}, withTrack) {
  const trip = {id,date,endedAt,distanceKm,durationSeconds,samples,estimatedLiters,fuelCoveredSeconds,summary,details:details(fields)};
  if (withTrack) {
    trip.routeTruncated = routeTruncated === true;
    trip.routeSegments = (Array.isArray(routeSegments) ? routeSegments : []).filter(Array.isArray)
      .map(line => line.map(point => Array.isArray(point) ? point.slice(0,2) : null));
  }
  return trip;
}
