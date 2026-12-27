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
  } catch (e) {}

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

(async () => {
  console.clear();
  console.log('\x1b[38;5;129m╭──────────────────────────────────────────╮\x1b[0m');
  console.log('\x1b[38;5;129m│                                          │\x1b[0m');
  console.log('\x1b[38;5;129m│             \x1b[1;38;5;87mError 404.     \x1b[0m              \x1b[38;5;129m│\x1b[0m');
  console.log('\x1b[38;5;129m│                                          │\x1b[0m');
  console.log('\x1b[38;5;129m╰──────────────────────────────────────────╯\x1b[0m');
  await ensureWebGlobals();

  require('dotenv').config();
  const {
    Client,
    Options,
    MessageEmbed,
    MessageActionRow,
    MessageButton,
    Modal,
    TextInputComponent,
  } = require('discord.js-selfbot-v13');
  const { joinVoiceChannel } = require('@discordjs/voice');

  const OWNER_IDS = (process.env.OWNER_IDS || '1449596453654630534')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const HOST_PREFIX = process.env.PREFIX || '!';

  // Default Guild & Channel IDs (fallback ila ma kanouch f .env / FadeHost Environment)
  const DEFAULT_GUILD_ID = '1358811362590986480';
  const DEFAULT_CHANNEL_ID = '1581547274532818997';

  // Accept TOKEN_1..TOKEN_10, wlla DISCORD_TOKEN ila howa li m7tout f FadeHost
  const tokens = [
    process.env.TOKEN_1 || process.env.DISCORD_TOKEN,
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

  const rawPairs = [
    {
      guildId: process.env.GUILD_ID || DEFAULT_GUILD_ID,
      channelId: process.env.CHANNEL_ID || DEFAULT_CHANNEL_ID,
    },
    { guildId: process.env.GUILD_ID_2, channelId: process.env.CHANNEL_ID_2 },
    { guildId: process.env.GUILD_ID_3, channelId: process.env.CHANNEL_ID_3 },
    { guildId: process.env.GUILD_ID_4, channelId: process.env.CHANNEL_ID_4 },
    { guildId: process.env.GUILD_ID_5, channelId: process.env.CHANNEL_ID_5 },
  ];
  const pairs = rawPairs.filter((p) => p.guildId && p.channelId);

  const lockedNumber = parseInt(process.env.ACTIVE_PAIR || '', 10);
  const lockedPair = Number.isInteger(lockedNumber) ? pairs[lockedNumber - 1] || null : null;
  const SPLIT = (process.env.MODE || 'together').toLowerCase() === 'split';

  if (pairs.length > 0) {
    console.log(
      lockedPair
        ? `Locked to guild ${lockedPair.guildId} / channel ${lockedPair.channelId}.`
        : SPLIT
          ? `Split mode: each of the ${tokens.length} account(s) has its own channel (${pairs.length} pair(s) available).`
          : `Together mode: rotating through ${pairs.length} pair(s), all ${tokens.length} account(s) together.`
    );
  }

  if (tokens.length === 0) {
    console.error('ERROR: No tokens provided in .env (TOKEN_1 or DISCORD_TOKEN)');
    process.exit(1);
  }

  async function startBot(token, index, options = {}) {
    const activePairs = options.overridePairs || pairs;
    const isLockedSingle = Boolean(options.lockSinglePair || lockedPair);
    const enableHostCommand = Boolean(options.enableHostCommand);
    const sendDaily = options.sendDaily !== false;

    const client = new Client({
      checkUpdate: false,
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
        VoiceStateManager: Infinity,
      }),
    });

    let statusInterval = null;
    let msgInterval = null;
    const voiceState = { selfMute: false, selfDeaf: false };
    let cycle = 0;
    const currentPair = () => {
      if (options.overridePairs) return options.overridePairs[0];
      if (!activePairs.length) return null;
      return lockedPair || (SPLIT ? activePairs[index % activePairs.length] : activePairs[cycle % activePairs.length]);
    };

    const RETRY_DELAY = 5 * 1000;
    const STAY_TIME = (parseFloat(process.env.STAY_MINUTES) || 60) * 60 * 1000;
    const LEAVE_TIME = 60 * 1000;
    const leaveTimers = new Map();
    const connections = new Map();
    const plannedLeave = new Set();

    const scheduleLeave = (pair) => {
      const { guildId } = pair;
      if (leaveTimers.has(guildId)) clearTimeout(leaveTimers.get(guildId));

      leaveTimers.set(
        guildId,
        setTimeout(() => {
          leaveTimers.delete(guildId);
          plannedLeave.add(guildId);

          const conn = connections.get(guildId);
          try { if (conn) conn.destroy(); } catch (e) {}
          connections.delete(guildId);
          console.log(
            `⏸️ [${client.user.username}] Left ${guildId} after ${STAY_TIME / 60000} min. Rejoining in 1 minute...`
          );

          setTimeout(async () => {
            plannedLeave.delete(guildId);
            if (!isLockedSingle && !SPLIT) cycle++;
            await joinCurrent();
          }, LEAVE_TIME);
        }, STAY_TIME)
      );
    };

    const tryJoinChannel = async (pair) => {
      if (!pair) return false;
      const { guildId, channelId } = pair;
      try {
        let guild = client.guilds.cache.get(guildId);
        if (!guild) guild = await client.guilds.fetch(guildId).catch(() => null);

        if (!guild) {
          console.error(`❌ [${index + 1}] Server not found: ${guildId}`);
          return false;
        }

        const currentChannelId = guild.voiceStates.cache.get(client.user.id)?.channelId;
        if (currentChannelId === channelId && connections.has(guildId)) {
          return true;
        }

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
          group: client.user.id,
        });
        connections.set(guildId, connection);

        if (!connection.__dbgAttached) {
          connection.__dbgAttached = true;
          connection.on('stateChange', (oldS, newS) => {
            if (newS.status === 'disconnected') {
              console.log(
                `ℹ️ [${client.user.username}] Voice disconnected in ${guildId} (reason: ${newS.reason}${newS.closeCode ? ', close code: ' + newS.closeCode : ''}).`
              );
            } else if (newS.status === 'destroyed') {
              console.log(`ℹ️ [${client.user.username}] Voice connection destroyed in ${guildId}.`);
            }
          });
          connection.on('error', (e) =>
            console.error(`❌ [${client.user.username}] Voice error in ${guildId}: ${e.message}`)
          );
        }

        scheduleLeave(pair);
        console.log(`🔊 [${client.user.username}] Joined channel ${channelId} in guild ${guildId}.`);
        return true;
      } catch (err) {
        console.error(`❌ [${index + 1}] Error joining ${guildId}/${channelId}:`, err.message);
        return false;
      }
    };

    const joinCurrent = async () => {
      if (!activePairs.length) return;
      for (let i = 0; i < activePairs.length; i++) {
        if (await tryJoinChannel(currentPair())) return;
        if (isLockedSingle || SPLIT) return;
        cycle++;
      }
    };

    const sendDailyMessage = async () => {
      if (!sendDaily) return;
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

    if (enableHostCommand) {
      client.on('messageCreate', async (message) => {
        if (!message.guild || message.author.bot) return;
        if (!OWNER_IDS.includes(message.author.id)) return;
        if (message.content.trim() !== `${HOST_PREFIX}host`) return;

        const panel = new MessageEmbed()
          .setTitle('Host Panel')
          .setDescription('• **ID Guild**\n• **ID Voice**\n\nCliquer 3la **Host** bach t-3mmrhom.');

        const row = new MessageActionRow().addComponents(
          new MessageButton()
            .setCustomId('open_host_panel')
            .setLabel('Host (ID Guild / ID Voice)')
            .setStyle('PRIMARY')
        );

        await message.reply({ embeds: [panel], components: [row] });
      });

      client.on('interactionCreate', async (interaction) => {
        if (!OWNER_IDS.includes(interaction.user.id)) return;

        if (interaction.isButton() && interaction.customId === 'open_host_panel') {
          const modal = new Modal()
            .setCustomId('host_panel_modal')
            .setTitle('Host Panel');

          const guildInput = new TextInputComponent()
            .setCustomId('guild_id')
            .setLabel('ID Guild')
            .setStyle('SHORT')
            .setRequired(true);

          const voiceInput = new TextInputComponent()
            .setCustomId('voice_id')
            .setLabel('ID Voice')
            .setStyle('SHORT')
            .setRequired(true);

          modal.addComponents(
            new MessageActionRow().addComponents(guildInput),
            new MessageActionRow().addComponents(voiceInput)
          );

          return interaction.showModal(modal);
        }

        if (interaction.isModalSubmit() && interaction.customId === 'host_panel_modal') {
          const guildId = interaction.fields.getTextInputValue('guild_id').trim();
          const channelId = interaction.fields.getTextInputValue('voice_id').trim();

          await interaction.deferReply({ ephemeral: true }).catch(() => {});
          const ok = await tryJoinChannel({ guildId, channelId });
          if (ok) {
            await interaction.editReply(`✅ Joined voice \`${channelId}\` in guild \`${guildId}\`.`);
          } else {
            await interaction.editReply(`❌ Ma qdrtch ndkhol l guild \`${guildId}\` / voice \`${channelId}\`.`);
          }
        }
      });
    }

    client.on('ready', async () => {
      client._hadReady = true;
      console.log(`✅ [${client.user.username}] Connected and status toggle active.`);
      joinCurrent();

      if (statusInterval) clearInterval(statusInterval);
      let isInvisible = false;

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
        if (plannedLeave.has(goneGuild)) return;

        const oldConn = connections.get(goneGuild);
        connections.delete(goneGuild);
        try { if (oldConn) oldConn.destroy(false); } catch (e) {}
        if (leaveTimers.has(goneGuild)) {
          clearTimeout(leaveTimers.get(goneGuild));
          leaveTimers.delete(goneGuild);
        }

        const target = currentPair();
        if (!target || goneGuild !== target.guildId) return;

        console.log(
          `⚠️ [${client.user.username}] Dropped from ${oldState.guild?.name || goneGuild}. Rejoining in 5 seconds...`
        );
        setTimeout(() => tryJoinChannel(target), RETRY_DELAY);
      }
    });

    client.on('shardDisconnect', () => {
      if (!client._hadReady) {
        console.error(`❌ Account ${index + 1}: token rejected, no restart. Check TOKEN_${index + 1} / DISCORD_TOKEN in .env.`);
        return;
      }
      console.log(`⚠️ Disconnected account ${index + 1}.. Retrying...`);
      if (statusInterval) clearInterval(statusInterval);
      if (msgInterval) clearInterval(msgInterval);
      leaveTimers.forEach((t) => clearTimeout(t));
      leaveTimers.clear();
      try { const d = client.destroy(); if (d && typeof d.catch === 'function') d.catch(() => {}); } catch (e) {}
      setTimeout(() => startBot(token, index, options), 5000);
    });

    await client.login(token).catch(() => {
      console.error(`Token ${index + 1} is incorrect!`);
      throw new Error('Invalid token');
    });

    return client;
  }

  (async () => {
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i]) {
        startBot(tokens[i], i, { enableHostCommand: i === 0 }).catch(() => {});
        await new Promise((r) => setTimeout(r, 7000));
      }
    }
  })();
})();
