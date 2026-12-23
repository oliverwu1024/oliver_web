//! Back end for the portfolio desk. It answers the addresses in
//! `lib/desk/types.ts`, taking over from the TypeScript version piece by piece.
//! Every calculation is checked against answers recorded from that version
//! (`fixtures/golden.json`), so switching over can't quietly change a number.

pub mod ai;
pub mod alerts;
pub mod allocation;
pub mod asset;
pub mod bitcoin;
pub mod boxes;
pub mod briefs;
pub mod buying;
pub mod candles;
pub mod changes;
pub mod chat;
pub mod chats;
pub mod commands;
pub mod context;
pub mod daily;
pub mod demo;
pub mod fx;
pub mod holdings;
pub mod hyperliquid;
pub mod indicators;
pub mod indices;
pub mod insights;
pub mod jobs;
pub mod journal;
pub mod login;
pub mod market;
pub mod names;
pub mod net;
pub mod news;
pub mod order;
pub mod order_list;
pub mod overview;
pub mod pages;
pub mod place;
pub mod radar;
pub mod records;
pub mod risk;
pub mod schedule;
pub mod schwab;
pub mod solana_defi;
pub mod stock_history;
pub mod stocks;
pub mod store;
pub mod telegram;
pub mod text;
pub mod web;
