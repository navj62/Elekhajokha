// app/api/tasks/route.ts
import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { requireSubscription } from "@/lib/requireSubscription";

export async function GET() {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({ where: { clerkUserId } });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

    const block = requireSubscription(user);
    if (block) return block;

    const tasks = await prisma.task.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json(tasks.map((t) => ({
      id: t.id,
      text: t.title,
      done: t.isDone,
      dueDate: t.dueDate?.toISOString() ?? null,
      createdAt: t.createdAt.toISOString(),
    })));
  } catch (e) {
    console.error("GET /api/tasks:", e);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({ where: { clerkUserId } });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

    const block = requireSubscription(user);
    if (block) return block;

    const body = await req.json();
    const { title, dueDate } = body;

    if (!title?.trim()) {
      return NextResponse.json({ error: "Title is required" }, { status: 400 });
    }
    if (title.trim().length > 500) {
      return NextResponse.json({ error: "VALIDATION", message: "Title must be at most 500 characters" }, { status: 400 });
    }

    const task = await prisma.task.create({
      data: {
        userId: user.id,
        title: title.trim(),
        dueDate: dueDate ? new Date(dueDate) : null,
      },
    });

    return NextResponse.json({
      id: task.id,
      text: task.title,
      done: task.isDone,
      dueDate: task.dueDate?.toISOString() ?? null,
      createdAt: task.createdAt.toISOString(),
    }, { status: 201 });
  } catch (e) {
    console.error("POST /api/tasks:", e);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
