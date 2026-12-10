/**
 * Core scanner module for logtui
 * Handles connecting to Hypersync and displaying the TUI
 */
import { toEventSelector } from "viem";
import { HypersyncClient, JoinMode } from "@envio-dev/hypersync-client";
import blessed from "blessed";
import chalk from "chalk";
import figlet from "figlet";
import supportsColor from "supports-color";

// Force terminal compatibility mode - stronger settings
// process.env.FORCE_COLOR = "3"; // Force full true color support - REMOVING THIS
process.env.NCURSES_NO_UTF8_ACS = "1";
process.env.TERM = "xterm-256color"; // Use more compatible terminal type

// Ensure chalk uses normal level for auto-detection
// chalk.level = 3; // REMOVING FORCED LEVEL

// Detect actual terminal color support
const hasColorSupport = !!supportsColor.stdout;
const has256ColorSupport = !!(
  supportsColor.stdout && supportsColor.stdout.has256
);
const hasTrueColorSupport = !!(
  supportsColor.stdout && supportsColor.stdout.has16m
);

// Log color support detection for verbose mode
if (process.env.DEBUG) {
  console.log(`Terminal color support detected:
  - Basic colors: ${hasColorSupport}
  - 256 colors: ${has256ColorSupport}
  - True colors: ${hasTrueColorSupport}
`);
}

/**
 * Run fn with stderr muted. blessed prints terminfo compile errors
 * (e.g. "Error on xterm-256color.Setulc") while it builds the screen;
 * they are harmless, so hide output for that step only.
 */
const withStderrMuted = (fn) => {
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    return fn();
  } finally {
    process.stderr.write = write;
  }
};

/**
 * Make one tiny query to check the API token. The client retries a rejected
 * token for most of a minute before failing, so catch that case up front.
 * Network trouble is left to the client's own retries.
 */
const checkApiToken = async (url, apiToken) => {
  let res;
  try {
    res = await fetch(`${url}/query`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from_block: 0,
        to_block: 1,
        field_selection: { block: ["number"] },
      }),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return;
  }
  if (res.status === 401 || res.status === 403) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      `HyperSync rejected ENVIO_API_TOKEN: ${body.error || res.statusText}`
    );
  }
};

/**
 * Event name from a signature such as "Transfer(address,address,uint256)"
 * or "event Transfer(address indexed from, ...)".
 */
const eventName = (sig) =>
  sig
    .trim()
    .replace(/^event\s+/, "")
    .split("(")[0]
    .trim();

/**
 * Format numbers with commas
 * @param {number|string} num - Number to format
 * @returns {string} Formatted number
 */
const formatNumber = (num) => {
  if (num === null || num === undefined) return "0";
  return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
};

/**
 * Create and run the scanner with TUI
 * @param {Object} options - Scanner options
 * @param {string} options.networkUrl - Hypersync network URL
 * @param {Array<string>} options.eventSignatures - Event signatures to scan for
 * @param {string} options.title - Title for the TUI
 * @returns {Promise<void>}
 */
export async function createScanner({
  networkUrl,
  eventSignatures,
  title = "Event Scanner",
}) {
  // Initialize Hypersync client (requires ENVIO_API_TOKEN)
  const apiToken = process.env.ENVIO_API_TOKEN;
  if (!apiToken) {
    throw new Error(
      "Missing ENVIO_API_TOKEN. Get a token at https://docs.envio.dev/docs/HyperSync/api-tokens"
    );
  }
  await checkApiToken(networkUrl, apiToken);
  const client = new HypersyncClient({
    url: networkUrl,
    apiToken,
  });

  // Create topic0 hashes from event signatures. toEventSelector accepts
  // both "Transfer(address,address,uint256)" and the form with names.
  const topic0_list = eventSignatures.map((sig) => {
    try {
      return toEventSelector(sig);
    } catch {
      throw new Error(`Invalid event signature: ${sig}`);
    }
  });

  // Define the Hypersync query to get events we're interested in
  let query = {
    fromBlock: 0,
    logs: [
      {
        // Get all events that have any of the topic0 values we want
        topics: [topic0_list],
      },
    ],
    fieldSelection: {
      log: ["Topic0"],
    },
    // Only logs are needed; skip joining their transactions and blocks
    joinMode: JoinMode.JoinNothing,
  };

  // Track event counts - will be populated dynamically
  const eventCounts = {
    Total: 0,
    Unknown: 0,
  };

  // Create a mapping of topic0 hash to event name
  const topic0ToName = {};

  // Initialize event counts for each signature
  eventSignatures.forEach((sig, i) => {
    const name = eventName(sig);
    topic0ToName[topic0_list[i]] = name;
    eventCounts[name] = 0;
  });

  //=============================================================================
  // TUI SETUP
  //=============================================================================

  // Create blessed screen with improved compatibility settings
  const screen = withStderrMuted(() =>
    blessed.screen({
      smartCSR: true,
      title,
      dockBorders: true,
      fullUnicode: true,
      forceUnicode: true,
      autoPadding: true,
      terminal: "xterm-color", // Use simpler terminal type
      fastCSR: true,
      useBCE: true, // Use Background Color Erase for better rendering
    })
  );

  // Define UI color scheme with multiple fallback options tailored to detected capabilities
  // A selection of beautiful baby blue options
  const colorOptions = {
    trueColor: {
      primary: "#FFFFFF", // Pure white for logo
      secondary: "#00BFFF", // Keep baby blue for borders and other elements
      tertiary: "#87CEFA", // Light sky blue as another option
    },
    ansi256: {
      // These are the closest ANSI 256 color codes
      primary: 15, // White
      secondary: 39, // Closest to deep sky blue
      tertiary: 45, // A lighter baby blue
    },
    basic: {
      // When only basic ANSI colors are available
      primary: "white", // Simple white
      secondary: "cyanBright", // For non-logo elements
      fallback: "cyan",
    },
  };

  // Select the best color scheme based on terminal capabilities
  const getOptimalColorScheme = () => {
    if (hasTrueColorSupport) {
      return {
        type: "hex",
        primary: colorOptions.trueColor.primary,
        secondary: colorOptions.trueColor.secondary,
      };
    } else if (has256ColorSupport) {
      return {
        type: "ansi256",
        primary: colorOptions.ansi256.primary,
        secondary: colorOptions.ansi256.secondary,
      };
    } else {
      return {
        type: "basic",
        primary: colorOptions.basic.primary,
        secondary: colorOptions.basic.secondary,
      };
    }
  };

  // Get the best color scheme for this terminal
  const colorScheme = getOptimalColorScheme();

  // Set the active color for border references - still using baby blue for borders
  let uiColor =
    colorScheme.type === "hex"
      ? colorOptions.trueColor.secondary
      : colorOptions.trueColor.secondary;

  // Create enhanced color function with multiple fallbacks based on terminal capabilities
  const safeHexColor = (text) => {
    try {
      if (colorScheme.type === "hex") {
        return chalk.hex(colorScheme.primary)(text);
      } else if (colorScheme.type === "ansi256") {
        return chalk.ansi256(colorScheme.primary)(text);
      } else {
        // Basic color mode
        return chalk[colorScheme.primary](text);
      }
    } catch (e) {
      // Ultimate fallback - use white which should be available everywhere
      return chalk.white(text);
    }
  };

  // Create specific color function for borders and other non-logo elements
  const borderColor = (text) => {
    try {
      if (colorScheme.type === "hex") {
        return chalk.hex(colorScheme.secondary)(text);
      } else if (colorScheme.type === "ansi256") {
        return chalk.ansi256(colorScheme.secondary)(text);
      } else {
        return chalk[colorScheme.secondary](text);
      }
    } catch (e) {
      return chalk.cyanBright(text);
    }
  };

  // Lay widgets out on a 12x12 grid of percentages, each with a cyan border
  const GRID = 12;
  const grid = {
    set(row, col, rowSpan, colSpan, factory, opts) {
      const widget = factory({
        ...opts,
        top: `${(row * 100) / GRID}%`,
        left: `${(col * 100) / GRID}%`,
        width: `${(colSpan * 100) / GRID}%`,
        height: `${(rowSpan * 100) / GRID}%`,
        border: { type: "line", fg: "cyan" },
      });
      screen.append(widget);
      return widget;
    },
  };

  // Create ASCII logo box
  const logo = grid.set(0, 0, 3, 12, blessed.box, {
    tags: true,
    align: "center",
    valign: "middle",
    border: {
      type: "line",
      fg: uiColor,
    },
  });

  // Define a direct neon cyan color using ANSI escape sequences
  // This should be universally visible in all terminals
  const NEON_CYAN = "\x1b[38;5;51m"; // Bright neon cyan (ANSI 256 color)
  const NEON_CYAN_BG = "\x1b[48;5;51m"; // Bright neon cyan background
  const RESET = "\x1b[0m"; // Reset to default color

  // Create a function to apply the neon cyan color to text - for consistency
  const neonCyanText = (text) => `${NEON_CYAN}${text}${RESET}`;

  // Create ASCII logo with direct approach
  try {
    // Generate the text first
    const logoText = figlet.textSync("ENVIO.DEV", {
      font: "ANSI Shadow",
      horizontalLayout: "full",
    });

    // Color it directly with neon cyan - should work universally
    const coloredLogo = NEON_CYAN + logoText + RESET;

    // Set the content directly
    logo.setContent(coloredLogo);
  } catch (error) {
    // Emergency fallback to plain text if all else fails
    logo.setContent(chalk.cyan.bold("ENVIO.DEV"));
  }

  // Create subtitle
  const subtitle = grid.set(3, 0, 1, 12, blessed.box, {
    content: chalk.yellow(` ${title} - Powered by Envio `),
    tags: true,
    align: "center",
    valign: "middle",
    style: {
      fg: "yellow",
      bold: true,
    },
  });

  // Create a custom progress bar
  const progressBox = grid.set(4, 0, 1, 12, blessed.box, {
    label: " Scanning Progress ",
    tags: true,
    border: {
      type: "line",
      fg: uiColor,
    },
    style: {
      fg: "white",
    },
  });

  // Create stats display
  const stats = grid.set(5, 0, 2, 6, blessed.box, {
    label: "Stats",
    tags: true,
    border: {
      type: "line",
      fg: uiColor,
    },
    style: {
      fg: "white",
    },
  });

  // Create event distribution display
  const eventDistribution = grid.set(5, 6, 2, 6, blessed.box, {
    label: "Event Distribution",
    tags: true,
    border: {
      type: "line",
      fg: uiColor,
    },
    style: {
      fg: "white",
    },
  });

  // Create log window
  const logWindow = grid.set(7, 0, 4, 12, blessed.log, {
    label: "Event Log",
    tags: true,
    border: {
      type: "line",
      fg: uiColor,
    },
    style: {
      fg: "green",
    },
    scrollback: 30,
  });

  // Exit on Escape, q, or Ctrl+C
  screen.key(["escape", "q", "C-c"], function (ch, key) {
    return process.exit(0);
  });

  // Custom function to update the progress bar display
  const updateProgressBar = (progress, label = "") => {
    try {
      // The box has one line: leave room for the percentage and label so
      // they don't wrap out of sight
      const text = ` ${(progress * 100).toFixed(2)}% ${label}`;
      const width = Math.max(10, progressBox.width - 2 - text.length);
      const filledWidth = Math.floor(width * progress);
      const emptyWidth = width - filledWidth;

      // Create the progress bar with our neon cyan color
      const filledBar = NEON_CYAN_BG + " ".repeat(filledWidth) + RESET;
      const emptyBar = chalk.bgBlack(" ".repeat(emptyWidth));

      // Update the progress box content
      progressBox.setContent(`${filledBar}${emptyBar}${text}`);
    } catch (err) {
      // Silently handle errors
    }
  };

  // Function to update event distribution display using ASCII bars
  const updateEventDistribution = (eventCounts) => {
    try {
      // Make sure we have some events before calculating percentages
      const hasEvents = eventCounts.Total > 0;

      // Get all event names (excluding Unknown and Total)
      const eventNames = Object.keys(eventCounts).filter(
        (key) => key !== "Unknown" && key !== "Total"
      );

      // Calculate the total (excluding unknown and total)
      const knownTotal = Math.max(
        eventNames.reduce((sum, name) => sum + eventCounts[name], 0),
        1 // Ensure we don't divide by zero
      );

      // Find max count for scaling
      const maxCount = Math.max(
        ...eventNames.map((name) => eventCounts[name]),
        1
      );

      // Create percentage bars for each event type - using simpler color approach
      const createBar = (count, color, maxWidth = 30) => {
        // Calculate scaled width to ensure small values are visible
        let width = 0;
        let percentage = 0;

        if (hasEvents) {
          percentage = count / knownTotal;

          // Use a logarithmic scale for better visualization when values are lopsided
          if (maxCount > 0 && count > 0) {
            // Ensure small values get at least a small bar
            const logScale = Math.log(count + 1) / Math.log(maxCount + 1);
            width = Math.max(1, Math.floor(logScale * maxWidth));
          }
        }

        // Use a more visible character for the bar
        const barChar = "■";
        // Use safe color approach
        return (
          color(barChar.repeat(width)) +
          ` ${formatNumber(count)} (${(percentage * 100).toFixed(1)}%)`
        );
      };

      // Add extra spacing for better readability
      const labelWidth = Math.max(12, ...eventNames.map((n) => n.length));

      // Use basic colors for better terminal compatibility
      const colors = [
        chalk.green, // Green
        chalk.yellow, // Yellow
        chalk.blue, // Blue
        chalk.red, // Red
        chalk.magenta, // Magenta
        chalk.cyan, // Cyan
        chalk.white, // White
      ];

      // Set the content with each bar on its own line
      const content = eventNames
        .map((name, index) => {
          const color = colors[index % colors.length];
          // Use neonCyanText for event names for consistency with other labels
          return `${neonCyanText(name.padEnd(labelWidth))} ${createBar(
            eventCounts[name],
            color
          )}`;
        })
        .join("\n");

      eventDistribution.setContent(content);
    } catch (err) {
      // Silently handle errors
    }
  };

  // Render the screen
  screen.render();

  //=============================================================================
  // MAIN FUNCTION
  //=============================================================================

  const startTime = performance.now();

  // Log startup
  logWindow.log(chalk.yellow(`Initializing Event Scanner...`));
  screen.render();

  try {
    //=========================================================================
    // STEP 1: Get blockchain height using Hypersync
    //=========================================================================
    const height = await client.getHeight();
    logWindow.log(
      `Starting scan from block ${safeHexColor("0")} to ${safeHexColor(
        formatNumber(height)
      )}`
    );
    screen.render();

    //=========================================================================
    // STEP 2: Stream events from Hypersync
    //=========================================================================
    logWindow.log(chalk.green("Starting event stream..."));
    screen.render();
    const stream = await client.stream(query, {});

    // Update subtitle to show network
    subtitle.setContent(
      chalk.yellow(` ${title} - Block Height: ${formatNumber(height)} `)
    );
    screen.render();

    //=========================================================================
    // STEP 3: Process streaming data
    //=========================================================================
    let lastLogUpdate = 0;
    let lastDistributionUpdate = 0;

    // Initialize progress bar
    updateProgressBar(0, `Block: 0/${formatNumber(height)}`);

    // Initialize distribution display
    updateEventDistribution(eventCounts);

    screen.render();

    while (true) {
      // Get the next batch of data from Hypersync
      const res = await stream.recv();

      // Quit if we reached the tip of the blockchain
      if (res === null) {
        logWindow.log(chalk.green("✓ Reached the tip of the blockchain!"));
        updateProgressBar(
          1,
          `Block: ${formatNumber(height)}/${formatNumber(height)}`
        );
        screen.render();
        break;
      }

      // Make sure we have a nextBlock value
      if (!res.nextBlock) {
        logWindow.log(chalk.yellow("Warning: Missing nextBlock in response"));
        continue;
      }

      // Process logs if any exist in this batch
      if (
        res.data &&
        res.data.logs &&
        Array.isArray(res.data.logs) &&
        res.data.logs.length > 0
      ) {
        // Process logs based on their topic0 value
        res.data.logs.forEach((log) => {
          if (!log) return; // Skip if log is null

          eventCounts.Total++;

          if (!log.topics || !Array.isArray(log.topics) || !log.topics[0]) {
            eventCounts.Unknown++;
            return;
          }

          const topic0 = log.topics[0];
          const name = topic0ToName[topic0] || "Unknown";

          if (name === "Unknown") {
            eventCounts.Unknown++;
          } else {
            eventCounts[name] = (eventCounts[name] || 0) + 1;
          }
        });
      }

      // Update the fromBlock for the next iteration
      if (res.nextBlock) {
        query.fromBlock = res.nextBlock;
      }

      // Calculate time stats
      const currentTime = performance.now();
      const seconds = Math.max((currentTime - startTime) / 1000, 0.1); // Avoid division by zero
      const eventsPerSecond = (eventCounts.Total / seconds).toFixed(1);

      // Calculate progress
      const progress = Math.min(res.nextBlock / height, 1);

      // Update the progress bar
      updateProgressBar(
        progress,
        `Block: ${formatNumber(res.nextBlock)}/${formatNumber(height)}`
      );

      // Update stats display
      try {
        stats.setContent(
          `${neonCyanText("Current Block")}: ${formatNumber(res.nextBlock)}\n` +
            `${neonCyanText("Progress")}: ${(progress * 100).toFixed(2)}%\n` +
            `${neonCyanText("Total Events")}: ${formatNumber(
              eventCounts.Total
            )}\n` +
            `${neonCyanText("Elapsed Time")}: ${seconds.toFixed(1)}s\n` +
            `${neonCyanText("Speed")}: ${formatNumber(
              eventsPerSecond
            )} events/s`
        );
      } catch (statsError) {
        // Silently handle errors
      }

      // Update event distribution periodically
      if (res.nextBlock - lastDistributionUpdate >= 10000) {
        updateEventDistribution(eventCounts);
        lastDistributionUpdate = res.nextBlock;
      }

      // Log progress periodically to avoid too many updates
      if (res.nextBlock - lastLogUpdate >= 50000) {
        logWindow.log(
          `${neonCyanText("Block")} ${formatNumber(
            res.nextBlock
          )} | ${formatNumber(
            eventCounts.Total
          )} events | ${eventsPerSecond} events/s`
        );
        lastLogUpdate = res.nextBlock;
      }

      // Render the updated screen
      screen.render();
    }

    //=========================================================================
    // Final summary
    //=========================================================================
    const totalTime = Math.max((performance.now() - startTime) / 1000, 0.1); // Avoid division by zero

    // Update final stats
    stats.setContent(
      `${neonCyanText("Blocks Scanned")}: ${formatNumber(height)}\n` +
        `${neonCyanText("Total Events")}: ${formatNumber(
          eventCounts.Total
        )}\n` +
        `${neonCyanText("Elapsed Time")}: ${totalTime.toFixed(1)}s\n` +
        `${neonCyanText("Avg Speed")}: ${formatNumber(
          Math.round(eventCounts.Total / totalTime)
        )} events/s`
    );

    // Final distribution update
    updateEventDistribution(eventCounts);

    // Log completion
    logWindow.log(chalk.green("✓ Scan complete!"));
    logWindow.log(
      chalk.yellow(`Total processing time: ${totalTime.toFixed(2)} seconds`)
    );
    logWindow.log(
      chalk.yellow(
        `Average speed: ${formatNumber(
          Math.round(eventCounts.Total / totalTime)
        )} events/second`
      )
    );

    // Bold final message
    subtitle.setContent(chalk.green.bold(" Scan Complete - Press Q to Exit "));

    // Render final screen
    screen.render();

    // Wait for user to exit
    await new Promise((resolve) => setTimeout(resolve, 1000000000));
  } catch (error) {
    // Leave the full-screen UI so the error stays readable after exit
    screen.destroy();
    console.error(chalk.red(`Error: ${error.message}`));
    process.exit(1);
  }
}
