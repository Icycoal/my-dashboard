//! IBKR session keepalive: the gateway's brokerage session dies after a few
//! minutes of inactivity, forcing a fresh browser login every time you look
//! away. Tick once a minute — tickle a live session, silently reauthenticate
//! a lapsed one — so a single morning login survives the whole day.
//! Idles quietly while the gateway isn't running at all.

use std::time::Duration;

use crate::services::ibkr;
use crate::state::AppState;

pub fn start(state: AppState) {
    tracing::info!("IBKR keepalive starting (tick every 60s)");
    tokio::spawn(async move {
        // Tracks the last observed session state so we only log transitions —
        // a 60 s loop would otherwise flood the log.
        //   None        = gateway down / never seen a session
        //   Some(true)  = session alive
        //   Some(false) = gateway up, session lapsed or not logged in
        let mut was_alive: Option<bool> = None;
        loop {
            tick(&state, &mut was_alive).await;
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}

async fn tick(state: &AppState, was_alive: &mut Option<bool>) {
    match ibkr::is_authenticated(state).await {
        // Gateway not running — nothing to keep alive.
        Err(_) => *was_alive = None,

        Ok(true) => {
            ibkr::tickle(state).await;
            if *was_alive != Some(true) {
                tracing::info!("IBKR session alive — keepalive engaged");
            }
            *was_alive = Some(true);
        }

        Ok(false) => {
            // Only try to revive a session we've actually seen alive — before
            // the first browser login there's nothing to reauthenticate against,
            // and hammering /reauthenticate pre-login is pointless noise.
            if *was_alive == Some(true) {
                if ibkr::ensure_brokerage_session(state).await.is_ok() {
                    tracing::info!("IBKR session lapsed — revived via reauthenticate");
                    *was_alive = Some(true);
                    return;
                }
                tracing::warn!("IBKR session lapsed and reauthenticate failed — browser login needed");
            }
            *was_alive = Some(false);
        }
    }
}
