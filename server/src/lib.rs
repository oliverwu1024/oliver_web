//! Back end for the portfolio desk. It answers the addresses in
//! `lib/desk/types.ts`, taking over from the TypeScript version piece by piece.
//! Every calculation is checked against answers recorded from that version
//! (`fixtures/golden.json`), so switching over can't quietly change a number.

pub mod allocation;
pub mod asset;
pub mod boxes;
pub mod candles;
pub mod indicators;
pub mod journal;
pub mod market;
pub mod radar;
pub mod risk;
pub mod store;
pub mod web;
