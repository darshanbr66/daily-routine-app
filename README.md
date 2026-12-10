# Daily Routine & Productivity App

A full-stack productivity application designed to help people organize everyday work and personal activities.

**Live application:** https://daily-routine-app-zeta.vercel.app  
**Repository:** https://github.com/darshanbr66/daily-routine-app

## Overview

The project uses a React-based frontend and a Node.js/Express backend, with MongoDB for persistent data storage. It is structured as a client/server application.

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React 19, Vite, Tailwind CSS 4 |
| State & data | Redux Toolkit, TanStack Query, Axios |
| Backend | Node.js, Express 5 |
| Database | MongoDB, Mongoose |
| Authentication & security | JWT, bcrypt, Helmet, Express Rate Limit |
| Testing | Node.js test runner, Supertest, MongoDB Memory Server |
| Tooling | Git, npm, Docker Compose |

## Application Areas

The application is organized around productivity and everyday workflows, including:

- User authentication and account management
- Task and routine management
- Notes and personal organization
- Shared expense and settlement workflows

Features and availability may evolve as development continues.

## Repository Structure

```text
.
├── client/          # React + Vite frontend
├── server/          # Express API and application services
├── docs/            # Project documentation
└── docker-compose.yml
```

## Getting Started

### Prerequisites

- Node.js (use a version compatible with the project dependencies)
- npm
- MongoDB connection for local development, unless using the provided local infrastructure

### Install dependencies

Open separate terminals:

```bash
cd client
npm install
```

```bash
cd server
npm install
```

### Configure environment

Create local environment files using the examples or setup guidance provided in the respective client/server folders. Add your own database connection string and authentication secrets. Never commit real credentials or environment files.

### Run locally

Start the backend:

```bash
cd server
npm run dev
```

Start the frontend in another terminal:

```bash
cd client
npm run dev
```

Refer to the project documentation and environment examples for the exact configuration required by your setup.

## Tests

Backend test suite:

```bash
cd server
npm test
```

Frontend unit tests:

```bash
cd client
npm run test:unit
```

## Project Notes

- This repository is actively evolving; the live application and the current default branch may not always contain identical features.
- Do not commit `.env` files, API keys, passwords, database credentials, or private user data.
- For bugs or suggestions, use the repository's Issues tab.

---

Built by [Darshan B R](https://github.com/darshanbr66).
