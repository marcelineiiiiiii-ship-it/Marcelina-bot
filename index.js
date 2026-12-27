// Ensure required web globals (Blob, File, ReadableStream) are present before loading other modules.
async function ensureWebGlobals() {
  if (!global.ReadableStream) {
    global.ReadableStream = require('stream').Readable;
  }

  // Minimal DOMException polyfill for environments without it
  if (typeof DOMException === 'undefined') {
    global.DOMException = class DOMException extends Error {
      constructor(message = '', name = 'Error') {
        super(message);
        this.name = name;
        if (Error.captureStackTrace) Error.captureStackTrace(this, this.constructor);
      }
    };
  }

  // If both Blob and File already exist, done.
  if (typeof Blob !== 'undefined' && typeof File !== 'undefined') return;

  // Prefer Node's built-in Blob if available.
  try {
    const { Blob: NodeBlob } = require('buffer');
    if (NodeBlob && typeof Blob === 'undefined') global.Blob = NodeBlob;
  } catch (e) { }

  // If still missing Blob or File, dynamically import the ESM-only fetch-blob package.
  if (typeof Blob === 'undefined' || typeof File === 'undefined') {
    try {
      const mod = await import('fetch-blob');
      const ns = mod.default ? { ...mod, default: mod.default } : mod;
      global.Blob = global.Blob || ns.Blob || ns.default || ns;
      global.File = global.File || ns.File || (ns.default && ns.default.File) || ns.File;
    } catch (err) {
      console.error('Failed to polyfill Blob/File:', err);
      process.exit(1);
    }
  }
}

// Run initialization and then load the rest of the app.
(async () => {
  console.clear();
  console.log('\x1b[38;5;129m╭──────────────────────────────────────────╮\x1b[0m');
  console.log('\x1b[38;5;129m│                                          │\x1b[0m');
  console.log('\x1b[38;5;129m│             \x1b[1;38;5;87mError 404.     \x1b[0m              \x1b[38;5;129m│\x1b[0m');
  console.log('\x1b[38;5;129m│                                          │\x1b[0m');
  console.log('\x1b[38;5;129m╰──────────────────────────────────────────╯\x1b[0m');
  await ensureWebGlobals();

  require('dotenv').config();
  const { Client, Options } = require('discord.js-selfbot-v13');
  const { joinVoiceChannel } = require('@discordjs/voice');

  const tokens = [
    process.env.TOKEN_1,
    process.env.TOKEN_2,
    process.env.TOKEN_3,
    process.env.TOKEN_4,
    process.env.TOKEN_5,
    process.env.TOKEN_6,
    process.env.TOKEN_7,
    process.env.TOKEN_8,
    process.env.TOKEN_9,
    process.env.TOKEN_10,
  ].filter(Boolean);

  // Guild/Channel pairs. The original pair (GUILD_ID / CHANNEL_ID) plus
  // extra pairs (GUILD_ID_2..5 / CHANNEL_ID_2..5).
  // A normal Discord USER account can only sit in ONE voice channel at a time
  // (across all servers), so they cannot be in every pair at the same instant.
  // Instead ALL tokens stay together and hop to the next pair after each
  // 1-hour stay (1 -> 2 -> 3 -> 4 -> 5 -> 1 ...).
  const rawPairs = [
    { guildId: process.env.GUILD_ID, channelId: process.env.CHANNEL_ID },
    { guildId: process.env.GUILD_ID_2, channelId: process.env.CHANNEL_ID_2 },
    { guildId: process.env.GUILD_ID_3, channelId: process.env.CHANNEL_ID_3 },
    { guildId: process.env.GUILD_ID_4, channelId: process.env.CHANNEL_ID_4 },
    { guildId: process.env.GUILD_ID_5, channelId: process.env.CHANNEL_ID_5 },
  ];
  const pairs = rawPairs.filter(p => p.guildId && p.channelId);

  if (pairs.length === 0) {
    console.error('ERROR: No valid GUILD_ID/CHANNEL_ID pairs found in .env');
    process.exit(1);
  }
  // ACTIVE_PAIR (optional): set 1-5 to LOCK all accounts to that one pair.
  // Leave it empty (default) to ROTATE through every filled pair automatically.
  const lockedNumber = parseInt(process.env.ACTIVE_PAIR || '', 10);
  const lockedPair = Number.isInteger(lockedNumber) ? (pairs[lockedNumber - 1] || null) : null;
  // MODE=split               : token 1 -> pair 1, token 2 -> pair 2, token 3 -> pair 3 ...
  //                           so every channel is occupied AT THE SAME TIME (1 account per channel).
  //                           After STAY_MINUTES each account leaves, waits 1 min, rejoins ITS OWN channel.
  // MODE=together (default) : like the ORIGINAL file: all accounts join the SAME channel together.
  //                           With several pairs filled in they hop to the next pair after STAY_MINUTES
  //                           (set ACTIVE_PAIR=1 to stay only in guild 1 / channel 1).
  const SPLIT = (process.env.MODE || 'together').toLowerCase() === 'split';
  console.log(lockedPair
    ? `Locked to guild ${lockedPair.guildId} / channel ${lockedPair.channelId}.`
    : SPLIT
      ? `Split mode: each of the ${tokens.length} account(s) has its own channel (${pairs.length} pair(s) available).`
      : `Together mode: rotating through ${pairs.length} pair(s), all ${tokens.length} account(s) together.`);

  if (tokens.length === 0) {
    console.error('ERROR: No tokens provided in .env (TOKEN_1, TOKEN_2, ...)');
    process.exit(1);
  }

  async function startBot(token, index) {
    const client = new Client({
      checkUpdate: false,
      // This is a self-bot: by default it caches EVERY member, presence,
      // message, reaction, etc. for every server the account is in — that
      // is the main reason RAM keeps climbing with more accounts/servers.
      // We only need guild/channel/voice-state data, so drop the rest.
      makeCache: Options.cacheWithLimits({
        MessageManager: 0,
        PresenceManager: 0,
        ReactionManager: 0,
        GuildMemberManager: 0,
        GuildBanManager: 0,
        GuildInviteManager: 0,
        GuildEmojiManager: 0,
        GuildStickerManager: 0,
        GuildScheduledEventManager: 0,
        ThreadManager: 0,
        StageInstanceManager: 0,
        ApplicationCommandManager: 0,
        VoiceStateManager: Infinity, // needed for voice join/leave tracking
      }),
    });
    let statusInterval = null;
    let msgInterval = null; // daily text message timer
    const voiceState = { selfMute: false, selfDeaf: false }; // always unmuted, no auto mute/deafen
    let cycle = 0; // which pair we are on (all accounts advance together, once per hour)
    const currentPair = () => lockedPair || (SPLIT ? pairs[index % pairs.length] : pairs[cycle % pairs.length]);
    const RETRY_DELAY = 5 * 1000;           // if kicked/dropped by accident, come back fast (5s)
    const STAY_TIME = (parseFloat(process.env.STAY_MINUTES) || 60) * 60 * 1000; // stay in each channel (default 60 min)...
    const LEAVE_TIME = 60 * 1000;           // ...then leave for 1 minute, then rejoin (forever)
    const leaveTimers = new Map();          // guildId -> timeout for the next planned leave
    const connections = new Map();          // guildId -> voice connection
    const plannedLeave = new Set();         // guilds we are leaving on purpose

    // After 1 hour in voice: leave on purpose, wait 1 minute, rejoin (which
    // starts the next 1-hour countdown) -> repeats forever.
    const scheduleLeave = (pair) => {
      const { guildId } = pair;
      if (leaveTimers.has(guildId)) clearTimeout(leaveTimers.get(guildId));

      leaveTimers.set(guildId, setTimeout(() => {
        leaveTimers.delete(guildId);
        plannedLeave.add(guildId);

        const conn = connections.get(guildId);
        try { if (conn) conn.destroy(); } catch (e) { }
        connections.delete(guildId);
        console.log(`⏸️ [${client.user.username}] Left ${guildId} after ${STAY_TIME / 60000} min. Rejoining in 1 minute...`);

        setTimeout(async () => {
          plannedLeave.delete(guildId);
          if (!lockedPair && !SPLIT) cycle++; // together mode: move on to the next pair
          await joinCurrent();
        }, LEAVE_TIME);
      }, STAY_TIME));
    };

    // Function to handle joining logic for a single guild/channel pair
    const tryJoinChannel = async (pair) => {
      const { guildId, channelId } = pair;
      try {
        // Fetch guild to check current status
        let guild = client.guilds.cache.get(guildId);
        if (!guild) guild = await client.guilds.fetch(guildId).catch(() => null);

        if (!guild) {
          console.error(`❌ [${index + 1}] Server not found: ${guildId}`);
          return false;
        }

        const currentChannelId = guild.voiceStates.cache.get(client.user.id)?.channelId;
        if (currentChannelId === channelId && connections.has(guildId)) {
          // Already connected to this exact channel with a live connection.
          return true;
        }
        // NOTE: if Discord still shows us in this channel from an OLD session
        // but we have no live connection, we join anyway. Otherwise no
        // connection/timer exists and the rotation would never start.

        const channel = await client.channels.fetch(channelId).catch(() => null);
        if (!channel) {
          console.error(`❌ [${index + 1}] Channel not found: ${channelId}`);
          return false;
        }

        const adapterCreator = guild.voiceAdapterCreator;
        if (!adapterCreator) throw new Error('voiceAdapterCreator not available');

        const connection = joinVoiceChannel({
          channelId,
          guildId,
          adapterCreator,
          selfMute: voiceState.selfMute,
          selfDeaf: voiceState.selfDeaf,
          group: client.user.id
        });
        connections.set(guildId, connection);

        // Diagnostics: show WHY Discord drops this account from voice.
        if (!connection.__dbgAttached) {
          connection.__dbgAttached = true;
          connection.on('stateChange', (oldS, newS) => {
            if (newS.status === 'disconnected') {
              console.log(`ℹ️ [${client.user.username}] Voice disconnected in ${guildId} (reason: ${newS.reason}${newS.closeCode ? ', close code: ' + newS.closeCode : ''}).`);
            } else if (newS.status === 'destroyed') {
              console.log(`ℹ️ [${client.user.username}] Voice connection destroyed in ${guildId}.`);
            }
          });
          connection.on('error', (e) => console.error(`❌ [${client.user.username}] Voice error in ${guildId}: ${e.message}`));
        }
        scheduleLeave(pair); // start the 1-hour countdown from this join

        console.log(`🔊 [${client.user.username}] Joined channel ${channelId} in guild ${guildId}.`);
        return true;

      } catch (err) {
        console.error(`❌ [${index + 1}] Error joining ${guildId}/${channelId}:`, err.message);
        return false;
      }
    };

    // Try to (re)join every configured guild/channel pair.
    // Join the current pair; if it is broken (bad ID / not a member) skip to the next.
    const joinCurrent = async () => {
      for (let i = 0; i < pairs.length; i++) {
        if (await tryJoinChannel(currentPair())) return;
        if (lockedPair || SPLIT) return;
        cycle++;
      }
    };
    const joinAll = joinCurrent;

    // Send ONE message to the configured text channel. Runs once at boot and
    // then every 24 hours, for every token.
    const sendDailyMessage = async () => {
      const textGuildId = process.env.TEXT_GUILD_ID;
      const textChannelId = process.env.TEXT_CHANNEL_ID;
      const textMessage = process.env.MESSAGE;

      if (!textChannelId || !textMessage) {
        if (!client._noTextWarned) {
          client._noTextWarned = true;
          console.log('ℹ️ Daily message skipped: set TEXT_CHANNEL_ID and MESSAGE in the Env tab.');
        }
        return;
      }

      try {
        const channel = await client.channels.fetch(textChannelId).catch(() => null);
        if (!channel || typeof channel.send !== 'function') {
          console.error(`❌ [${client.user.username}] Text channel ${textChannelId} not found or not writable.`);
          return;
        }
        if (textGuildId && channel.guildId && channel.guildId !== textGuildId) {
          console.error(`❌ [${client.user.username}] Channel ${textChannelId} is not in guild ${textGuildId}, message not sent.`);
          return;
        }
        await channel.send(textMessage);
        console.log(`💬 [${client.user.username}] Daily message sent to ${textChannelId}.`);
      } catch (e) {
        console.error(`❌ [${client.user.username}] Daily message failed: ${e.message}`);
      }
    };

    client.on('ready', async () => {
      client._hadReady = true; // used by shardDisconnect: only a real session is worth restarting
      console.log(`✅ [${client.user.username}] Connected and status toggle active.`);
      joinAll(); // Initial join on startup

      // --- Status Toggler (Invisible <=> DND) ---
      // 'ready' can fire again after a resume/reconnect, so clear any
      // previous interval first or we'd stack up duplicates forever.
      if (statusInterval) clearInterval(statusInterval);
      let isInvisible = false;

      // --- Daily text message: one message per 24h per account ---
      // Configured in the Env tab: TEXT_CHANNEL_ID (required), MESSAGE (required),
      // TEXT_GUILD_ID (optional, only used to double-check the channel is in it).
      if (msgInterval) clearInterval(msgInterval);
      sendDailyMessage();
      msgInterval = setInterval(sendDailyMessage, 24 * 60 * 60 * 1000);
      statusInterval = setInterval(() => {
        isInvisible = !isInvisible;
        const nextStatus = isInvisible ? 'invisible' : 'dnd';
        client.user.setStatus(nextStatus);

      }, 30 * 60 * 1000);



    });

    client.on('voiceStateUpdate', (oldState, newState) => {

      if (newState.id !== client.user.id) return;

      if (oldState.channelId && !newState.channelId) {
        const goneGuild = oldState.guild.id;

        // Planned hourly leave: the cycle above will rejoin by itself.
        if (plannedLeave.has(goneGuild)) return;

        // Forget the dead connection / timer for that guild (without sending
        // a "leave" payload, the account may already be in another channel).
        const oldConn = connections.get(goneGuild);
        connections.delete(goneGuild);
        try { if (oldConn) oldConn.destroy(false); } catch (e) { }
        if (leaveTimers.has(goneGuild)) {
          clearTimeout(leaveTimers.get(goneGuild));
          leaveTimers.delete(goneGuild);
        }

        // A user account can only be in ONE voice channel. Leaving some OTHER
        // server just means Discord moved us to the channel we asked for (or
        // it is an old leftover session) -> NOT a drop, do NOT rejoin it.
        const target = currentPair();
        if (goneGuild !== target.guildId) return;

        console.log(`⚠️ [${client.user.username}] Dropped from ${oldState.guild?.name || goneGuild}. Rejoining in 5 seconds...`);

        setTimeout(() => tryJoinChannel(target), RETRY_DELAY);
      }

    });

    client.on('shardDisconnect', () => {
      // Never logged in with this token: it is invalid/expired, so restarting
      // every 5s would just hammer Discord. Report once and stop.
      if (!client._hadReady) {
        console.error(`❌ Account ${index + 1}: token rejected, no restart. Check TOKEN_${index + 1} in .env.`);
        return;
      }
      console.log(`⚠️ Disconnected account ${index + 1}.. Retrying...`);
      if (statusInterval) clearInterval(statusInterval);
      if (msgInterval) clearInterval(msgInterval);
      leaveTimers.forEach((t) => clearTimeout(t));
      leaveTimers.clear();
      try { const d = client.destroy(); if (d && typeof d.catch === 'function') d.catch(() => {}); } catch (e) { }
      setTimeout(() => startBot(token, index), 5000);
    });

    client.login(token).catch(e => console.error(`Token ${index + 1} is incorrect!`));
  }

  // Start all bots with a delay between them
  (async () => {
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i]) {
        startBot(tokens[i], i);
        await new Promise(r => setTimeout(r, 7000));
      }
    }
  })();


})();
