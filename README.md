# 🧪 AI Web Testing Agent

An intelligent automated web testing tool powered by AI that can understand natural language test descriptions and execute them on live websites. The system uses Groq's LLM for test planning and Browserbase for remote browser automation.

## 🌟 Features

- **Natural Language Testing**: Describe your test in plain English
- **AI-Powered Test Planning**: Automatically generates step-by-step test execution plans
- **Visual Feedback**: Captures screenshots at each test step
- **Smart Popup Handling**: Automatically dismisses modals, cookie banners, and overlays
- **Retry Mechanisms**: Built-in retry logic for flaky web elements
- **Detailed Reporting**: Comprehensive pass/fail status with statistics
- **Pre-configured URLs**: Quick-select popular websites for testing

## 📋 Table of Contents

- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Configuration](#configuration)
- [Usage](#usage)
- [Project Structure](#project-structure)
- [API Documentation](#api-documentation)
- [Architecture](#architecture)
- [Troubleshooting](#troubleshooting)
- [Limitations](#limitations)
- [Contributing](#contributing)

## 🔧 Prerequisites

Before running this project, ensure you have:

- **Node.js** (v14 or higher)
- **npm** or **yarn**
- **Groq API Key** ([Get one here](https://console.groq.com/))
- **Browserbase Account** ([Sign up here](https://www.browserbase.com/))
  - Browserbase API Key
  - Browserbase Project ID

## 📦 Installation

1. **Clone the repository**
   ```bash
   git clone <repository-url>
   cd automatic-tester
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Create environment file**
   
   Create a `.env` file in the root directory:
   ```env
   GROQ_API_KEY=your_groq_api_key_here
   BROWSERBASE_API_KEY=your_browserbase_api_key_here
   BROWSERBASE_PROJECT_ID=your_browserbase_project_id_here
   ```

## ⚙️ Configuration

### Environment Variables

| Variable | Description | Required |
|----------|-------------|----------|
| `GROQ_API_KEY` | API key for Groq LLM service | Yes |
| `BROWSERBASE_API_KEY` | API key for Browserbase browser automation | Yes |
| `BROWSERBASE_PROJECT_ID` | Your Browserbase project identifier | Yes |

### Browser Session Settings

The default session timeout is set to **600 seconds (10 minutes)**. You can modify this in `server.js`:

```javascript
session = await bb.createSession({ 
  keepAlive: true, 
  timeout: 600  // Adjust this value (max: 21600 seconds = 6 hours)
});
```

## 🚀 Usage

### Starting the Server

```bash
node server.js
```

The server will start on `http://localhost:3000`

### Web Interface

1. Open your browser and navigate to `http://localhost:3000`
2. Choose from pre-configured URLs or enter a custom URL
3. Describe your test in natural language
4. Click "🚀 Run Test"
5. Wait 2-3 minutes for results

### Example Test Descriptions

**Simple Navigation Test:**
```
Go to homepage, find the sign in button, click it, verify login form appears
```

**Search Test:**
```
Search for restaurant "The Wolseley Piccadilly" on the website, locate it in the results, and extract the exact cashback percentage displayed
```

**Form Submission Test:**
```
Click on contact form, fill in name field with "John Doe", fill in email with "john@example.com", click submit button, verify success message
```

## 📁 Project Structure

```
automatic-tester/
├── fronted/              # Frontend files
│   ├── index.html        # Main web interface
│   └── style.css         # Styling for web interface
├── server.js             # Express server & automation logic
├── package.json          # Project dependencies
├── .env                  # Environment variables (create this)
└── README.md            # This file
```

## 🔌 API Documentation

### POST `/api/run-test`

Execute an automated test based on natural language description.

**Request Body:**
```json
{
  "testDescription": "Your test description in natural language",
  "baseUrl": "https://example.com"
}
```

**Response (Success):**
```json
{
  "testId": "uuid-v4-string",
  "test": "Original test description",
  "steps": [
    {
      "step": 1,
      "action": "Page Load",
      "status": "pass",
      "details": "Loaded https://example.com",
      "screenshot": "base64-encoded-image"
    }
  ],
  "final_result": "PASS",
  "analysis": "5/5 steps passed (100%). All test objectives met.",
  "statistics": {
    "total": 5,
    "passed": 5,
    "failed": 0,
    "passRate": "100.0"
  },
  "screenshots": ["base64-image-1", "base64-image-2", "base64-image-3"]
}
```

**Response (Error):**
```json
{
  "error": "Error description",
  "test": "Original test description",
  "steps": [
    {
      "step": 1,
      "action": "Error Action",
      "status": "fail",
      "details": "Error details"
    }
  ],
  "final_result": "ERROR"
}
```

**Status Codes:**
- `200` - Test completed successfully
- `429` - Rate limit exceeded / API quota exhausted
- `500` - Server error during test execution

## 🏗️ Architecture

### System Components

1. **Express Server** (`server.js`)
   - Handles HTTP requests
   - Orchestrates test execution
   - Manages browser sessions

2. **AI Test Planner** (Groq LLM)
   - Converts natural language to test steps
   - Generates action sequences
   - Verifies test outcomes

3. **Browser Automation** (Browserbase + Puppeteer)
   - Executes browser actions
   - Captures screenshots
   - Handles page interactions

4. **Frontend** (`index.html`, `style.css`)
   - User interface for test submission
   - Displays test results and screenshots
   - Provides quick-select URLs

### Test Execution Flow

```
User Input → AI Test Planning → Test Execution → AI Verification → Results
     ↓              ↓                  ↓               ↓             ↓
Natural        Generate          Browser          Validate      Pass/Fail
Language       Steps             Actions          Outcome       + Stats
```

### Browser Tools Available to AI

The AI can use these tools during test execution:

| Tool | Description | Parameters |
|------|-------------|------------|
| `click_element` | Click on element by text or CSS selector | `text` or `selector` |
| `type_text` | Type text into input field | `selector`, `text` |
| `get_page_content` | Get current page text and URL | None |
| `wait_for_element` | Wait for element to appear | `selector`, `timeout` |
| `finish_test` | Complete test with result | `result`, `summary` |

### Popup Dismissal Strategies

The system employs **7 aggressive strategies** to handle popups:

1. Find and click close/dismiss buttons in high z-index containers
2. Click any visible button in popup/modal elements
3. Click outside modals with backdrops
4. Force remove persistent overlays and modals from DOM
5. Find and remove modal containers by class/id
6. Simulate Escape key press
7. Click on highest z-index overlay

## 🐛 Troubleshooting

### Common Issues

**1. "Missing environment variables" warning**
```
⚠️ Missing env vars: GROQ_API_KEY, BROWSERBASE_API_KEY. Requests will fail until they are set.
```
**Solution:** Create a `.env` file with all required variables.

**2. "API LIMIT EXCEEDED" error**
```
⚠️ API LIMIT EXCEEDED - You've reached your free tier limit.
```
**Solution:** Wait for quota reset or upgrade to paid tier.

**3. "Element not found" errors**
```
Element with text "Sign In" not found or not visible after 3 attempts
```
**Solution:** 
- Check if element exists on the page
- Try using CSS selector instead of text
- Increase retry attempts in code

**4. Browserbase connection timeout**
```
Puppeteer connect failed after 3 attempts
```
**Solution:**
- Verify Browserbase API key and project ID
- Check internet connectivity
- Ensure Browserbase service is operational

**5. Tests hanging or taking too long**
**Solution:**
- Reduce session timeout
- Simplify test description
- Check for infinite loops or blocked popups

### Debug Mode

Enable detailed logging by adding this to your `.env`:
```env
DEBUG=true
```

Then modify `server.js` to check for this variable and add more console logs.

## ⚠️ Limitations

1. **Rate Limits**: Free tier APIs have request limits
2. **Timeout Constraints**: Browserbase sessions max out at 6 hours
3. **Complex Interactions**: May struggle with:
   - Shadow DOM elements
   - Canvas-based interactions
   - Complex drag-and-drop
   - Multi-step authentication (2FA, Captchas)

4. **Cost**: Each test consumes API credits from both Groq and Browserbase
5. **Language Support**: Best performance with English language websites
6. **Dynamic Content**: May have issues with heavily dynamic content (infinite scroll, real-time updates)

## 🔒 Security Considerations

- **Never commit `.env` file** to version control
- **Store API keys securely**
- **Use environment-specific configurations**
- **Implement rate limiting** for production deployments
- **Validate user inputs** to prevent injection attacks
- **Use HTTPS** in production

## 🚀 Production Deployment

For production use:

1. **Use a process manager** (PM2, Forever)
   ```bash
   npm install -g pm2
   pm2 start server.js --name "ai-testing-agent"
   ```

2. **Set up reverse proxy** (Nginx, Apache)

3. **Enable HTTPS** with SSL certificates

4. **Configure environment variables** securely

5. **Set up logging and monitoring**

6. **Implement authentication** if needed

7. **Add request rate limiting**

## 📊 Performance Tips

- **Use specific CSS selectors** instead of text matching when possible
- **Keep test descriptions concise** but detailed
- **Reduce screenshot frequency** for faster execution
- **Cache common page interactions**
- **Batch similar tests** to reuse browser sessions

## 🤝 Contributing

Contributions are welcome! Please:

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## 📝 License

ISC License - See `package.json` for details

## 🙏 Acknowledgments

- **Groq** for fast LLM inference
- **Browserbase** for cloud browser infrastructure
- **Puppeteer** for browser automation APIs
- **Express.js** for web server framework

## 📞 Support

For issues, questions, or contributions:
- Open an issue on GitHub
- Check existing documentation
- Review troubleshooting section

---

**Built with ❤️ using AI-powered automation**
