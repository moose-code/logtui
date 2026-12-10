/**
 * Configuration module for logtui
 * Provides network endpoints and event signature presets
 */
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Public list of chains HyperSync serves
const NETWORKS_API_URL = "https://chains.hyperquery.xyz/active_chains";

// Snapshot shipped with the package, used when the API can't be reached.
// Regenerate with: npm run update-networks
const BUNDLED_FILE = path.join(__dirname, "networks.json");

// Per-user cache, refreshed from the API once a day
const CACHE_DIR = path.join(
  process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"),
  "logtui"
);
const CACHE_FILE = path.join(CACHE_DIR, "networks.json");
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

// Fallback if neither the API, the cache nor the snapshot is available
export const DEFAULT_NETWORKS = {
  eth: "https://1.hypersync.xyz",
  arbitrum: "https://42161.hypersync.xyz",
  optimism: "https://10.hypersync.xyz",
  base: "https://8453.hypersync.xyz",
  polygon: "https://137.hypersync.xyz",
};

/**
 * Build the endpoint URL for a chain from the API.
 * Chain-id hostnames work for every EVM chain, while some name hostnames
 * don't resolve. "-traces" datasets share their chain's id, so they keep
 * their name hostname.
 */
export function toHypersyncUrl({ name, chain_id }) {
  if (name.endsWith("-traces") || !chain_id) {
    return `https://${name}.hypersync.xyz`;
  }
  return `https://${chain_id}.hypersync.xyz`;
}

/**
 * Turn the API's chain list into { name: url }, EVM chains only.
 */
export function networksFromChains(chains) {
  const result = {};
  for (const chain of chains) {
    if (chain.ecosystem !== "evm") continue;
    result[chain.name] = toHypersyncUrl(chain);
  }
  return result;
}

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

const isNetworkMap = (value) =>
  value && typeof value === "object" && Object.keys(value).length > 0;

function loadBundledNetworks() {
  const bundled = readJson(BUNDLED_FILE);
  return isNetworkMap(bundled) ? bundled : { ...DEFAULT_NETWORKS };
}

function loadCache() {
  const cache = readJson(CACHE_FILE);
  if (!cache || !isNetworkMap(cache.networks)) return null;
  return cache;
}

function saveCache(networks) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(
      CACHE_FILE,
      JSON.stringify({ fetchedAt: Date.now(), networks }, null, 2)
    );
  } catch {
    // A read-only home directory just means no cache
  }
}

// Runtime networks: start from the cache or the snapshot, so lookups work
// before fetchNetworks() has run.
export let NETWORKS = loadCache()?.networks ?? loadBundledNetworks();

/**
 * Load the network list.
 * Uses the user cache while it is less than a day old, otherwise asks the
 * API. If the API fails, keeps the cache or the bundled snapshot.
 * @param {boolean} forceRefresh - Ask the API even if the cache is fresh
 * @returns {Promise<Object>} Network names mapped to HyperSync URLs
 */
export async function fetchNetworks(forceRefresh = false) {
  const cache = loadCache();
  if (
    !forceRefresh &&
    cache &&
    Date.now() - (cache.fetchedAt || 0) < CACHE_MAX_AGE_MS
  ) {
    NETWORKS = cache.networks;
    return NETWORKS;
  }

  try {
    const response = await fetch(NETWORKS_API_URL, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`API responded with status ${response.status}`);
    }
    const networks = networksFromChains(await response.json());
    if (!isNetworkMap(networks)) throw new Error("API returned no networks");
    NETWORKS = networks;
    saveCache(networks);
  } catch (error) {
    NETWORKS = cache?.networks ?? loadBundledNetworks();
    if (forceRefresh) throw error;
  }
  return NETWORKS;
}

/**
 * Force refresh networks from the API
 * @returns {Promise<Object>} Updated networks list
 */
export async function refreshNetworks() {
  return await fetchNetworks(true);
}

// Event signature presets
export const EVENT_PRESETS = {
  "uniswap-v3": {
    name: "Uniswap V3",
    description: "Uniswap V3 core events",
    signatures: [
      "PoolCreated(address,address,uint24,int24,address)",
      "Burn(address,int24,int24,uint128,uint256,uint256)",
      "Initialize(uint160,int24)",
      "Mint(address,address,int24,int24,uint128,uint256,uint256)",
      "Swap(address,address,int256,int256,uint160,uint128,int24)",
    ],
  },
  "uniswap-v4": {
    name: "Uniswap V4",
    description: "Uniswap V4 PoolManager events",
    signatures: [
      "Donate(bytes32,address,uint256,uint256)",
      "Initialize(bytes32,address,address,uint24,int24,address,uint160,int24)",
      "ModifyLiquidity(bytes32,address,int24,int24,int256,bytes32)",
      "Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)",
      "Transfer(address,address,address,uint256,uint256)",
    ],
  },
  erc20: {
    name: "ERC-20",
    description: "Standard ERC-20 token events",
    signatures: [
      "Transfer(address,address,uint256)",
      "Approval(address,address,uint256)",
    ],
  },
  erc721: {
    name: "ERC-721",
    description: "Standard ERC-721 NFT events",
    signatures: [
      "Transfer(address,address,uint256)",
      "Approval(address,address,uint256)",
      "ApprovalForAll(address,address,bool)",
    ],
  },
  // Oracle Presets
  "chainlink-price-feeds": {
    name: "Chainlink Price Feeds",
    description: "Chainlink price oracle events",
    signatures: [
      "AnswerUpdated(int256,uint256,uint256)",
      "NewRound(uint256,address,uint256)",
      "ResponseReceived(int256,uint256,address)",
      "AggregatorConfigSet(address,address,address)",
      "RoundDetailsUpdated(uint128,uint32,int192,uint32)",
    ],
  },
  "chainlink-vrf": {
    name: "Chainlink VRF",
    description: "Chainlink Verifiable Random Function events",
    signatures: [
      "RandomWordsRequested(bytes32,uint256,uint256,uint64,uint16,uint32,uint32,address)",
      "RandomWordsFulfilled(uint256,uint256,uint96,bool)",
      "ConfigSet(uint16,uint32,uint32,uint32,uint32)",
      "SubscriptionCreated(uint64,address)",
      "SubscriptionFunded(uint64,uint256,uint256)",
    ],
  },
  pyth: {
    name: "Pyth Network",
    description: "Pyth Network oracle events",
    signatures: [
      "BatchPriceFeedUpdate(bytes32[],bytes[])",
      "PriceFeedUpdate(bytes32,bytes)",
      "BatchPriceUpdate(bytes32[],int64[],uint64[],int32[],uint32[])",
      "PriceUpdate(bytes32,int64,uint64,int32,uint32)",
    ],
  },
  uma: {
    name: "UMA Protocol",
    description: "UMA Oracle events",
    signatures: [
      "PriceProposed(address,uint256,uint256,int256)",
      "PriceDisputed(address,uint256,uint256,int256)",
      "PriceSettled(address,uint256,int256,uint256)",
    ],
  },
  // DeFi Presets
  aave: {
    name: "Aave V3",
    description: "Aave V3 lending protocol events",
    signatures: [
      "Supply(address,address,address,uint256,uint16)",
      "Withdraw(address,address,address,uint256)",
      "Borrow(address,address,address,uint256,uint256,uint16)",
      "Repay(address,address,address,uint256,bool)",
      "LiquidationCall(address,address,address,uint256,uint256,address,bool)",
    ],
  },
  curve: {
    name: "Curve Finance",
    description: "Curve pool events",
    signatures: [
      "TokenExchange(address,int128,uint256,int128,uint256)",
      "AddLiquidity(address,uint256[],uint256,uint256)",
      "RemoveLiquidity(address,uint256,uint256[])",
      "RemoveLiquidityOne(address,uint256,uint256)",
    ],
  },
  // Cross-chain & Bridges
  layerzero: {
    name: "LayerZero",
    description: "LayerZero cross-chain messaging events",
    signatures: [
      "MessageSent(bytes,uint64,bytes32,bytes)",
      "PacketReceived(uint16,bytes,address,uint64,bytes32)",
      "RelayerAdded(address,uint16)",
      "RelayerRemoved(address,uint16)",
    ],
  },
  weth: {
    name: "WETH",
    description: "Wrapped Ether events",
    signatures: [
      "Deposit(address,uint256)",
      "Withdrawal(address,uint256)",
      "Transfer(address,address,uint256)",
      "Approval(address,address,uint256)",
    ],
  },
  // L2 Infrastructure
  arbitrum: {
    name: "Arbitrum",
    description: "Arbitrum sequencer and bridge events",
    signatures: [
      "SequencerBatchDelivered(uint256,bytes32,address,uint256)",
      "MessageDelivered(uint256,bytes32,address,uint8,address,bytes32)",
      "BridgeCallTriggered(address,address,uint256,bytes)",
    ],
  },
  // Gaming/NFTs
  blur: {
    name: "Blur",
    description: "Blur NFT marketplace events",
    signatures: [
      "OrdersMatched(address,address,bytes32,bytes32)",
      "NonceIncremented(address,uint256)",
      "NewBlurExchange(address)",
      "NewExecutionDelegate(address)",
    ],
  },
  axie: {
    name: "Axie Infinity",
    description: "Axie Infinity game events",
    signatures: [
      "AxieSpawned(uint256,uint256,uint256,uint256,uint256)",
      "AxieBred(address,uint256,uint256,uint256)",
      "Transfer(address,address,uint256)",
      "BreedingApproval(address,uint256,address)",
    ],
  },
  // Stablecoins
  usdc: {
    name: "USDC",
    description: "USD Coin stablecoin events",
    signatures: [
      "Transfer(address,address,uint256)",
      "Approval(address,address,uint256)",
      "Mint(address,uint256)",
      "Burn(address,uint256)",
      "BlacklistAdded(address)",
      "BlacklistRemoved(address)",
    ],
  },
  // DAOs/Governance
  ens: {
    name: "ENS",
    description: "Ethereum Name Service registry events",
    signatures: [
      "NewOwner(bytes32,bytes32,address)",
      "Transfer(bytes32,address)",
      "NewResolver(bytes32,address)",
      "NewTTL(bytes32,uint64)",
      "NameRegistered(string,bytes32,address,uint256,uint256)",
    ],
  },
  // Emerging/Trending
  erc4337: {
    name: "ERC-4337",
    description: "Account Abstraction events",
    signatures: [
      "UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)",
      "AccountDeployed(bytes32,address,address,address)",
    ],
  },
  universalRouter: {
    name: "Uniswap Universal Router",
    description: "Uniswap's intent-based router events",
    signatures: [
      "RewardsSent(address,uint256)",
      "ERC20Transferred(address,address,uint256)",
      "ERC721Transferred(address,address,address,uint256)",
      "ERC1155Transferred(address,address,address,uint256,uint256)",
    ],
  },
};

/**
 * Get network URL from network name
 * @param {string} network - Network name
 * @returns {string} Network URL
 */
export function getNetworkUrl(network) {
  if (!NETWORKS[network]) {
    throw new Error(
      `Network '${network}' not supported. Available networks: ${Object.keys(
        NETWORKS
      )
        .slice(0, 10)
        .join(", ")}... (Use --list-networks to see all)`
    );
  }
  return NETWORKS[network];
}

/**
 * Get event signatures from preset name
 * @param {string} presetName - Preset name
 * @returns {Array<string>} Array of event signatures
 */
export function getEventSignatures(presetName) {
  if (!EVENT_PRESETS[presetName]) {
    throw new Error(
      `Preset '${presetName}' not found. Available presets: ${Object.keys(
        EVENT_PRESETS
      ).join(", ")}`
    );
  }
  return EVENT_PRESETS[presetName].signatures;
}

/**
 * Check if a preset exists
 * @param {string} presetName - Preset name
 * @returns {boolean} Whether the preset exists
 */
export function hasPreset(presetName) {
  return Boolean(EVENT_PRESETS[presetName]);
}

/**
 * List all available presets
 * @returns {Object} All presets with name and description
 */
export function listPresets() {
  return Object.entries(EVENT_PRESETS).map(([id, preset]) => ({
    id,
    name: preset.name,
    description: preset.description,
  }));
}
