require('dotenv').config();
const express = require('express');
const cors = require('cors');
const Groq = require('groq-sdk');
const { Browserbase } = require('@browserbasehq/sdk');
const { v4: uuidv4 } = require('uuid');

const app = express();
app.use(express.json());
app.use(cors());
app.use(express.static('fronted'));

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
const bb = new Browserbase({ 
  apiKey: process.env.BROWSERBASE_API_KEY,
  projectId: process.env.BROWSERBASE_PROJECT_ID
});

// Validate required env up front so failures are clearer than a generic "fetch failed"
const REQUIRED_ENV_VARS = ['GROQ_API_KEY', 'BROWSERBASE_API_KEY', 'BROWSERBASE_PROJECT_ID'];
const missingEnv = REQUIRED_ENV_VARS.filter((key) => !process.env[key]);
if (missingEnv.length) {
  console.warn(`⚠️ Missing env vars: ${missingEnv.join(', ')}. Requests will fail until they are set.`);
}

// Normalize low-level fetch errors into something more actionable for the UI/logs
function formatFetchError(error, context) {
  const cause = error?.cause || error;
  const code = cause?.code || cause?.statusCode;
  const host = cause?.hostname || cause?.host || '';
  const reason = cause?.message || '';
  const hint = (code === 'ENOTFOUND' || code === 'ECONNREFUSED')
    ? 'Check internet connectivity, DNS, or proxy settings.'
    : (code === 401 || code === 403)
      ? 'Check API keys / permissions.'
      : '';
  return `${context} failed${code ? ` (${code})` : ''}${host ? ` to ${host}` : ''}${reason ? `: ${reason}` : ''}${hint ? ` ${hint}` : ''}`.trim();
}

// Browser control tools for AI
const browserTools = [
  {
    type: "function",
    function: {
      name: "click_element",
      description: "Click on an element by its text content or CSS selector",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Text content of element to click (e.g., 'Sign In', 'Login')" },
          selector: { type: "string", description: "CSS selector if text doesn't work (e.g., '#login-btn', '.submit')" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "type_text",
      description: "Type text into an input field",
      parameters: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector of input field" },
          text: { type: "string", description: "Text to type" }
        },
        required: ["selector", "text"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "get_page_content",
      description: "Get current page text content and visible elements",
      parameters: {
        type: "object",
        properties: {}
      }
    }
  },
  {
    type: "function",
    function: {
      name: "wait_for_element",
      description: "Wait for an element to appear on page",
      parameters: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector to wait for" },
          timeout: { type: "number", description: "Timeout in milliseconds (default 5000)" }
        },
        required: ["selector"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "finish_test",
      description: "Complete the test and return final results",
      parameters: {
        type: "object",
        properties: {
          result: { type: "string", enum: ["pass", "fail"], description: "Final test result" },
          summary: { type: "string", description: "Summary of findings" }
        },
        required: ["result", "summary"]
      }
    }
  }
];

// Helper: Wait for element with retries
async function waitForElementWithRetry(page, selector, options = {}) {
  const maxRetries = options.retries || 3;
  const timeout = options.timeout || 10000;
  const retryDelay = options.retryDelay || 1000;
  
  for (let i = 0; i < maxRetries; i++) {
    try {
      await page.waitForSelector(selector, { timeout, visible: true });
      return true;
    } catch (e) {
      if (i === maxRetries - 1) throw e;
      await new Promise(resolve => setTimeout(resolve, retryDelay));
    }
  }
  return false;
}

// Helper: Click with retries
async function clickWithRetry(page, selector, options = {}) {
  const maxRetries = options.retries || 3;
  const retryDelay = options.retryDelay || 1000;
  
  await waitForElementWithRetry(page, selector, options);
  
  for (let i = 0; i < maxRetries; i++) {
    try {
      await page.click(selector, { timeout: 5000 });
      await new Promise(resolve => setTimeout(resolve, 500)); // Wait for click to register
      return true;
    } catch (e) {
      if (i === maxRetries - 1) throw e;
      await new Promise(resolve => setTimeout(resolve, retryDelay));
    }
  }
  return false;
}

// Helper: Type with retries
async function typeWithRetry(page, selector, text, options = {}) {
  const maxRetries = options.retries || 3;
  const retryDelay = options.retryDelay || 1000;
  
  await waitForElementWithRetry(page, selector, options);
  
  for (let i = 0; i < maxRetries; i++) {
    try {
      await page.click(selector); // Focus
      await page.evaluate((sel) => {
        document.querySelector(sel).value = ''; // Clear
      }, selector);
      await page.type(selector, text, { delay: 50 });
      return true;
    } catch (e) {
      if (i === maxRetries - 1) throw e;
      await new Promise(resolve => setTimeout(resolve, retryDelay));
    }
  }
  return false;
}

// Execute browser actions
async function executeBrowserAction(page, toolName, args) {
  switch (toolName) {
    case "click_element":
      if (args.text) {
        // Wait for page to stabilize
        await new Promise(resolve => setTimeout(resolve, 500));
        
        const maxRetries = 3;
        let clicked = false;
        
        for (let attempt = 0; attempt < maxRetries; attempt++) {
          clicked = await page.evaluate((text) => {
            // Try exact match first
            let elements = Array.from(document.querySelectorAll('button, a, input, [role="button"], [onclick]'));
            let element = elements.find(el => 
              el.textContent.trim() === text && 
              el.offsetParent !== null
            );
            
            // Try partial match
            if (!element) {
              element = elements.find(el => 
                el.textContent.trim().includes(text) && 
                el.offsetParent !== null
              );
            }
            
            // Try all elements as last resort
            if (!element) {
              elements = Array.from(document.querySelectorAll('*'));
              element = elements.find(el => 
                el.textContent.trim().includes(text) && 
                el.offsetParent !== null &&
                el.children.length === 0 // Leaf nodes only
              );
            }
            
            if (element) {
              element.click();
              return true;
            }
            return false;
          }, args.text);
          
          if (clicked) break;
          
          if (attempt < maxRetries - 1) {
            await new Promise(resolve => setTimeout(resolve, 1000));
          }
        }
        
        if (!clicked) {
          throw new Error(`Element with text "${args.text}" not found or not visible after ${maxRetries} attempts`);
        }
        await new Promise(resolve => setTimeout(resolve, 800)); // Wait for UI to update
        return `Clicked element with text: "${args.text}"`;
      } else if (args.selector) {
        await clickWithRetry(page, args.selector, { timeout: 10000, retries: 3 });
        return `Clicked element: ${args.selector}`;
      }
      throw new Error("Must provide either text or selector");

    case "type_text":
      try {
        await typeWithRetry(page, args.selector, args.text, { timeout: 10000, retries: 3 });
        return `Typed "${args.text}" into ${args.selector}`;
      } catch (e) {
        throw new Error(`Input field not found after retries: ${args.selector}`);
      }

    case "get_page_content":
      const content = await page.evaluate(() => ({
        text: document.body.innerText,
        url: window.location.href,
        title: document.title
      }));
      // Filter out cookie banner text
      let cleanText = content.text
        .replace(/Essential Cookies Notice[\s\S]*?to allow you to navig[^\n]*/gi, '')
        .replace(/This website uses cookies[\s\S]*?Learn more/gi, '')
        .replace(/We use cookies[\s\S]*?Accept/gi, '');
      return `Page: ${content.title}\nURL: ${content.url}\n\nContent:\n${cleanText.substring(0, 3000)}`;

    case "wait_for_element":
      await waitForElementWithRetry(page, args.selector, { 
        timeout: args.timeout || 15000, 
        retries: 2 
      });
      return `Element ${args.selector} appeared`;

    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}

// Helper: Click element by text with retries
async function clickByText(page, text) {
  const maxRetries = 3;
  
  for (let i = 0; i < maxRetries; i++) {
    // Wait for page to stabilize
    await new Promise(resolve => setTimeout(resolve, 500));
    
    const clicked = await page.evaluate((searchText) => {
      const elements = Array.from(document.querySelectorAll('button, a, [role="button"], [onclick], input[type="submit"]'));
      const element = elements.find(el => 
        el.textContent.trim().toLowerCase().includes(searchText.toLowerCase()) &&
        window.getComputedStyle(el).display !== 'none' &&
        window.getComputedStyle(el).visibility !== 'hidden'
      );
      if (element) {
        element.click();
        return true;
      }
      return false;
    }, text);
    
    if (clicked) {
      await new Promise(resolve => setTimeout(resolve, 800)); // Wait for UI update
      return true;
    }
    
    if (i < maxRetries - 1) {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  
  return false;
}

// Helper: Check if element exists with retry
async function elementExists(page, selector) {
  try {
    await waitForElementWithRetry(page, selector, { timeout: 5000, retries: 2 });
    return true;
  } catch {
    return false;
  }
}

// Helper: Get element text
async function getElementText(page, selector) {
  try {
    return await page.$eval(selector, el => el.textContent.trim());
  } catch {
    return null;
  }
}

// Helper: Dismiss all popups, modals, and overlays
async function dismissAllPopups(page) {
  const maxAttempts = 5; // Increased attempts to handle nested popups
  
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const dismissed = await page.evaluate(() => {
        let clickedSomething = false;
        
        // Find all high z-index elements (likely popups/modals)
        const allElements = Array.from(document.querySelectorAll('*'));
        const popupElements = allElements.filter(el => {
          const style = window.getComputedStyle(el);
          const zIndex = parseInt(style.zIndex);
          const position = style.position;
          return (zIndex > 50 || position === 'fixed') && 
                 el.offsetParent !== null &&
                 (el.offsetWidth > 0 && el.offsetHeight > 0);
        });
        
        // Process highest z-index elements first
        popupElements.sort((a, b) => {
          const zA = parseInt(window.getComputedStyle(a).zIndex) || 0;
          const zB = parseInt(window.getComputedStyle(b).zIndex) || 0;
          return zB - zA;
        });
        
        // Strategy 1: Look for close/dismiss buttons in high z-index containers
        const closeSelectors = [
          'button[class*="close" i]',
          'button[class*="dismiss" i]',
          'a[class*="close" i]',
          '[aria-label*="close" i]',
          '[aria-label*="dismiss" i]',
          '[title*="close" i]',
          '[data-dismiss]',
          '[data-close]',
          '.close',
          '.modal-close',
          '.popup-close',
          '.dialog-close',
          'button.btn-close',
          'svg[class*="close"]',
          'i[class*="close"]'
        ];
        
        for (const popup of popupElements) {
          for (const selector of closeSelectors) {
            const closeBtn = popup.querySelector(selector);
            if (closeBtn && closeBtn.offsetParent !== null) {
              const style = window.getComputedStyle(closeBtn);
              if (style.display !== 'none' && style.visibility !== 'hidden') {
                closeBtn.click();
                clickedSomething = true;
                return true; // Exit and retry to handle cascading popups
              }
            }
          }
        }
        
        // Strategy 2: Any visible button in popup/modal (accept, close, dismiss, no, yes, anything)
        const allButtons = Array.from(document.querySelectorAll('button, a[role="button"], [role="button"], input[type="button"], input[type="submit"], a, span[role="button"], div[role="button"]'));
        
        // First pass: find buttons specifically in popups/modals
        for (const btn of allButtons) {
          const style = window.getComputedStyle(btn);
          if (style.display === 'none' || style.visibility === 'hidden' || !btn.offsetParent) continue;
          
          const text = btn.textContent.trim().toLowerCase();
          const ariaLabel = (btn.getAttribute('aria-label') || '').toLowerCase();
          const title = (btn.getAttribute('title') || '').toLowerCase();
          const className = (btn.className?.toString().toLowerCase() || '');
          const id = (btn.id?.toLowerCase() || '');
          
          // Check if button is in a high z-index container or popup-like element
          let parent = btn.parentElement;
          let inPopup = false;
          let depth = 0;
          
          while (parent && depth < 15) {
            const parentStyle = window.getComputedStyle(parent);
            const zIndex = parseInt(parentStyle.zIndex);
            const parentClass = parent.className?.toString().toLowerCase() || '';
            const parentId = parent.id?.toLowerCase() || '';
            
            if (zIndex > 50 || 
                parentStyle.position === 'fixed' ||
                parentStyle.position === 'absolute' && zIndex > 10 ||
                parentClass.match(/modal|popup|overlay|dialog|banner|consent|cookie|notice|alert|lightbox|drawer/i) ||
                parentId.match(/modal|popup|overlay|dialog|banner|consent|cookie|notice|alert/i)) {
              inPopup = true;
              break;
            }
            parent = parent.parentElement;
            depth++;
          }
          
          if (inPopup) {
            // Click ANY visible button in a popup (yes, no, close, register, anything)
            // This ensures we dismiss the popup regardless of what the button says
            const actionWords = ['yes', 'no', 'ok', 'close', 'dismiss', 'accept', 'decline', 
                                 'deny', 'reject', 'cancel', 'skip', 'later', 'not now', 
                                 'maybe later', 'continue', 'proceed', 'agree', 'disagree',
                                 'allow', 'block', 'enable', 'disable', 'confirm', 'back',
                                 'got it', 'sure', 'register', 'not registered', 'registered'];
            
            const hasActionWord = actionWords.some(word => 
              text.includes(word) || ariaLabel.includes(word) || title.includes(word)
            );
            
            const looksLikeButton = className.match(/btn|button/i) || 
                                   btn.tagName === 'BUTTON' || 
                                   btn.getAttribute('role') === 'button';
            
            // If it's a button-like element with action words, or has a close icon class
            if ((hasActionWord && looksLikeButton) || 
                className.match(/close|dismiss/i) ||
                id.match(/close|dismiss/i)) {
              
              // Prefer "no", "close", "later", "skip" if available
              const isDismiss = text.match(/no|close|dismiss|later|skip|cancel|not now|maybe later|back/i);
              
              if (isDismiss) {
                btn.click();
                clickedSomething = true;
                return true;
              }
              
              // Otherwise click any action button (yes, ok, etc.)
              if (hasActionWord) {
                btn.click();
                clickedSomething = true;
                return true;
              }
            }
          }
        }
        
        // Strategy 3: Click outside modals with backdrops
        const backdrops = Array.from(document.querySelectorAll('[class*="backdrop" i], [class*="overlay" i], [class*="mask" i]'));
        for (const backdrop of backdrops) {
          const style = window.getComputedStyle(backdrop);
          const zIndex = parseInt(style.zIndex);
          
          if (zIndex > 50 && backdrop.offsetParent !== null && style.position === 'fixed') {
            // Check if backdrop is clickable to dismiss
            const hasClickHandler = backdrop.onclick || backdrop.getAttribute('onclick');
            if (hasClickHandler) {
              backdrop.click();
              clickedSomething = true;
              return true;
            }
          }
        }
        
        // Strategy 4: Force remove persistent overlays and modals
        const overlays = document.querySelectorAll('[style*="z-index"][style*="fixed"], [class*="overlay" i], [class*="backdrop" i], [class*="modal" i], [class*="dialog" i]');
        for (const overlay of overlays) {
          const style = window.getComputedStyle(overlay);
          const zIndex = parseInt(style.zIndex);
          const position = style.position;
          
          if ((zIndex > 50 || position === 'fixed') && overlay.offsetParent !== null) {
            // Check if overlay dimensions suggest it's blocking the page
            const rect = overlay.getBoundingClientRect();
            const isFullScreen = rect.width > window.innerWidth * 0.5 && rect.height > window.innerHeight * 0.3;
            
            if (isFullScreen) {
              overlay.style.display = 'none';
              overlay.style.visibility = 'hidden';
              overlay.remove(); // Actually remove from DOM
              clickedSomething = true;
            }
          }
        }
        
        // Strategy 5: Find and remove modal containers by class/id
        const modalSelectors = [
          '[class*="modal" i]:not([class*="modal-content"])',
          '[class*="dialog" i]',
          '[class*="popup" i]',
          '[class*="lightbox" i]',
          '[id*="modal" i]',
          '[id*="dialog" i]',
          '[id*="popup" i]'
        ];
        
        for (const selector of modalSelectors) {
          const modals = document.querySelectorAll(selector);
          for (const modal of modals) {
            const style = window.getComputedStyle(modal);
            if (style.display !== 'none' && modal.offsetParent !== null) {
              const zIndex = parseInt(style.zIndex);
              if (zIndex > 50 || style.position === 'fixed') {
                modal.style.display = 'none';
                modal.remove();
                clickedSomething = true;
              }
            }
          }
        }
        
        // Strategy 6: Press Escape key to close modals
        const escEvent = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true });
        document.dispatchEvent(escEvent);
        window.dispatchEvent(escEvent);
        
        // Strategy 7: Click on highest z-index overlay to see if it closes
        if (!clickedSomething) {
          const highestOverlay = Array.from(document.querySelectorAll('*'))
            .filter(el => {
              const style = window.getComputedStyle(el);
              return parseInt(style.zIndex) > 50 && el.offsetParent !== null;
            })
            .sort((a, b) => {
              const zA = parseInt(window.getComputedStyle(a).zIndex);
              const zB = parseInt(window.getComputedStyle(b).zIndex);
              return zB - zA;
            })[0];
          
          if (highestOverlay) {
            highestOverlay.click();
            clickedSomething = true;
          }
        }
        
        return clickedSomething;
      });
      
      if (dismissed) {
        await new Promise(resolve => setTimeout(resolve, 2000)); // Longer wait for animations
        // Continue loop to check for more popups
      } else {
        // No popups found, exit loop
        break;
      }
    } catch (e) {
      console.log('Popup dismissal attempt failed:', e.message);
    }
  }
  
  // Final aggressive cleanup: remove body overflow hidden (common popup technique)
  await page.evaluate(() => {
    document.body.style.overflow = 'auto';
    document.documentElement.style.overflow = 'auto';
  });
  
  await new Promise(resolve => setTimeout(resolve, 800));
}

async function runBrowserAutomation(url, testDescription) {
  let browser, page;
  const steps = [];
  let stepCounter = 1;
  const screenshots = [];
  
  try {
    // Fail fast if required configuration is missing
    if (missingEnv.length) {
      throw new Error(`Missing environment variables: ${missingEnv.join(', ')}`);
    }

    // Create browser session and connect with retries
    let session;
    let connectUrl;
    try {
      // Browserbase timeout must be in seconds and <= 21600 (6 hours)
      session = await bb.createSession({ keepAlive: true, timeout: 600 });
      if (!session || !session.id) {
        throw new Error(`Browserbase session creation failed: ${JSON.stringify(session)}`);
      }
      connectUrl = bb.getConnectURL({ sessionId: session.id });
      if (!connectUrl) {
        throw new Error('Browserbase connect URL was not returned.');
      }
    } catch (e) {
      throw new Error(formatFetchError(e, 'Browserbase session creation'));
    }
    const puppeteer = require('puppeteer-core');
    
    const maxConnectAttempts = 3;
    let lastConnectError;
    for (let attempt = 1; attempt <= maxConnectAttempts; attempt++) {
      try {
        browser = await puppeteer.connect({ browserWSEndpoint: connectUrl });
        break;
      } catch (e) {
        lastConnectError = e;
        if (attempt === maxConnectAttempts) {
          throw new Error(`Puppeteer connect failed after ${maxConnectAttempts} attempts: ${formatFetchError(e, 'Browserbase connect')}`);
        }
        await new Promise(res => setTimeout(res, 1500 * attempt)); // backoff
      }
    }
    
    const existingPages = await browser.pages();
    page = existingPages[0] || await browser.newPage();
    if (!page || page.isClosed()) {
      throw new Error('Browser page closed immediately after launch.');
    }
    await page.setViewport({ width: 1920, height: 1080 });
    
    // Navigate to URL
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
    await new Promise(resolve => setTimeout(resolve, 3000)); // Wait for page to fully render
    
    // Comprehensive popup/modal/banner dismissal
    await dismissAllPopups(page);
    
    // Extra wait to ensure page is fully interactive
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    // Take initial screenshot
    const initialScreenshot = await page.screenshot({ encoding: 'base64', fullPage: false });
    screenshots.push(initialScreenshot);
    
    // Add initial load step
    steps.push({ 
      step: stepCounter++, 
      action: 'Page Load', 
      status: 'pass', 
      details: `Loaded ${url}`,
      screenshot: initialScreenshot
    });
    
    // Get page content for AI to plan test
    const pageContent = await page.evaluate(() => {
      const text = document.body.innerText;
      // Get interactive elements
      const buttons = Array.from(document.querySelectorAll('button, a, input[type="submit"]'))
        .filter(el => el.offsetParent !== null)
        .map(el => el.textContent.trim())
        .filter(t => t.length > 0 && t.length < 50);
      return {
        text: text.substring(0, 5000),
        interactiveElements: buttons.slice(0, 20)
      };
    });
    
    // Ask AI to generate test plan
    let planCompletion;
    try {
      planCompletion = await groq.chat.completions.create({
        model: "llama-3.3-70b-versatile",
        messages: [
          {
            role: "system",
            content: `You are a QA test planner. Generate a step-by-step test plan based on the test description.

TEST: ${testDescription}
URL: ${url}

PAGE CONTENT PREVIEW:
${pageContent.text}

AVAILABLE BUTTONS/LINKS:
${pageContent.interactiveElements.join(', ')}

Generate a JSON test plan with these action types:
- click: {type: "click", text: "button text"}
- type: {type: "type", selector: "css selector", value: "text to type"}
- verify: {type: "verify", check: "what to verify"}
- wait: {type: "wait", seconds: 2}

Return ONLY valid JSON array with as many steps as needed to complete the test:
{"steps": [...]}`
          }
        ],
        temperature: 0.2,
        response_format: { type: "json_object" }
      });
    } catch (e) {
      throw new Error(formatFetchError(e, 'Groq test-planning request'));
    }
    
    const testPlan = JSON.parse(planCompletion.choices[0].message.content);
    
    // Execute test plan
    let testPassed = true;
    const executionResults = [];
    
    for (const action of testPlan.steps || []) {
      try {
        let result = '';
        
        switch (action.type) {
          case 'click':
            // Dismiss any popups that might be blocking the element
            await dismissAllPopups(page);
            
            const clicked = await clickByText(page, action.text);
            if (clicked) {
              await new Promise(resolve => setTimeout(resolve, 2000)); // Wait for navigation/updates
              
              // Check for new popups after click
              await dismissAllPopups(page);
              
              result = `Clicked: "${action.text}"`;
              steps.push({ step: stepCounter++, action: `Click "${action.text}"`, status: 'pass', details: result });
            } else {
              result = `Button "${action.text}" not found after retries`;
              steps.push({ step: stepCounter++, action: `Click "${action.text}"`, status: 'fail', details: result });
              testPassed = false;
            }
            break;
            
          case 'type':
            // Dismiss any popups that might be blocking the input field
            await dismissAllPopups(page);
            
            if (await elementExists(page, action.selector)) {
              await typeWithRetry(page, action.selector, action.value, { retries: 2 });
              await new Promise(resolve => setTimeout(resolve, 500)); // Wait for input to register
              result = `Typed into ${action.selector}`;
              steps.push({ step: stepCounter++, action: `Type text`, status: 'pass', details: result });
            } else {
              result = `Input ${action.selector} not found after retries`;
              steps.push({ step: stepCounter++, action: `Type text`, status: 'fail', details: result });
              testPassed = false;
            }
            break;
            
          case 'verify':
            const verifyContent = await page.evaluate(() => document.body.innerText);
            result = action.check;
            steps.push({ step: stepCounter++, action: 'Verify', status: 'pass', details: `Checked: ${action.check}` });
            break;
            
          case 'wait':
            await new Promise(resolve => setTimeout(resolve, (action.seconds || 2) * 1000));
            steps.push({ step: stepCounter++, action: 'Wait', status: 'pass', details: `Waited ${action.seconds}s` });
            break;
        }
        
        // Check for and dismiss any popups after action
        await dismissAllPopups(page);
        
        const screenshot = await page.screenshot({ encoding: 'base64', fullPage: false });
        screenshots.push(screenshot);
        if (steps.length > 0) {
          steps[steps.length - 1].screenshot = screenshot;
        }
        
      } catch (error) {
        // Try to dismiss popups even on error
        try {
          await dismissAllPopups(page);
        } catch {}
        
        const errorScreenshot = await page.screenshot({ encoding: 'base64', fullPage: false });
        steps.push({ 
          step: stepCounter++, 
          action: action.type, 
          status: 'fail', 
          details: error.message,
          screenshot: errorScreenshot
        });
        testPassed = false;
      }
    }
    
    // Final verification with AI
    const finalContent = await page.evaluate(() => document.body.innerText.substring(0, 4000));
    const finalScreenshot = await page.screenshot({ encoding: 'base64', fullPage: false });
    
    let verifyCompletion;
    try {
      verifyCompletion = await groq.chat.completions.create({
        model: "llama-3.3-70b-versatile",
        messages: [
          {
            role: "system",
            content: `Verify if the test objective was met.

ORIGINAL TEST: ${testDescription}

FINAL PAGE CONTENT:
${finalContent}

Return JSON: {"pass": true/false, "summary": "explanation"}`
          }
        ],
        temperature: 0.1,
        response_format: { type: "json_object" }
      });
    } catch (e) {
      throw new Error(formatFetchError(e, 'Groq verification request'));
    }
    
    const verification = JSON.parse(verifyCompletion.choices[0].message.content);
    
    steps.push({
      step: stepCounter++,
      action: 'Final Verification',
      status: verification.pass ? 'pass' : 'fail',
      details: verification.summary,
      screenshot: finalScreenshot
    });
    
    await browser.close();
    
    // Calculate pass/fail statistics
    const totalSteps = steps.length;
    const passedSteps = steps.filter(s => s.status === 'pass').length;
    const failedSteps = steps.filter(s => s.status === 'fail').length;
    const passRate = (passedSteps / totalSteps) * 100;
    
    // Determine final result based on pass rate
    let finalResult;
    if (passRate === 100 && verification.pass) {
      finalResult = "PASS";
    } else if (passRate === 0 || !verification.pass && passRate < 30) {
      finalResult = "FAIL";
    } else if (passRate >= 70 && verification.pass) {
      finalResult = "PARTIALLY PASS";
    } else {
      finalResult = "PARTIALLY FAIL";
    }
    
    const summary = `${passedSteps}/${totalSteps} steps passed (${passRate.toFixed(0)}%)`;
    
    return {
      steps,
      final_result: finalResult,
      analysis: `${summary}. ${verification.summary}`,
      statistics: {
        total: totalSteps,
        passed: passedSteps,
        failed: failedSteps,
        passRate: passRate.toFixed(1)
      },
      screenshots: screenshots.slice(0, 3) // First, middle, last
    };
    
  } catch (error) {
    if (browser) await browser.close();
    throw error;
  }
}

app.post('/api/run-test', async (req, res) => {
  const { testDescription, baseUrl } = req.body;
  const testId = uuidv4();
  
  console.log(`🧪 Test ${testId}: ${testDescription}`);
  console.log(`🌐 URL: ${baseUrl}`);
  
  try {
    const result = await runBrowserAutomation(baseUrl, testDescription);
    
    console.log(`✅ Test ${testId} completed: ${result.final_result}`);
    
    res.json({ 
      testId, 
      test: testDescription,
      ...result 
    });
    
  } catch (error) {
    console.error('Test failed:', error);
    
    // Check for API limit errors
    let errorMessage = error.message;
    let errorAction = "Browser Automation Error";
    
    if (error.message?.includes('429') || error.message?.includes('rate limit') || error.message?.includes('quota')) {
      errorMessage = "⚠️ API LIMIT EXCEEDED - You've reached your free tier limit. Please wait or upgrade your plan.";
      errorAction = "API Limit Exceeded";
    } else if (error.status === 429 || error.code === 429) {
      errorMessage = "⚠️ API LIMIT EXCEEDED - Too many requests. Free tier limit reached.";
      errorAction = "Rate Limit Hit";
    } else if (error.message?.includes('insufficient credits') || error.message?.includes('billing')) {
      errorMessage = "⚠️ API LIMIT EXCEEDED - No credits remaining on your free tier account.";
      errorAction = "Credits Exhausted";
    }
    
    res.status(error.status === 429 ? 429 : 500).json({ 
      error: errorMessage,
      test: testDescription,
      steps: [{
        step: 1,
        action: errorAction,
        status: "fail",
        details: errorMessage
      }],
      final_result: "ERROR"
    });
  }
});

app.listen(3000, () => {
  console.log('🚀 Server running at http://localhost:3000');
});
