/** How far back the first import of an ad account reads. */
export const FULL_AD_HISTORY_DAYS = 365;
/** How far back every later import reads again, because platforms still correct recent days. */
export const AD_REFRESH_LOOKBACK_DAYS = 35;
/** The mode of a sync run that read the full history. */
export const FULL_AD_READ = 'HISTORICAL';
